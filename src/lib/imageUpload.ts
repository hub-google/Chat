import { env } from './env';

export const IMAGE_EXPIRATION_SECONDS = 60 * 24 * 60 * 60;

type ImgBBResponse = {
  success?: boolean;
  error?: { message?: string };
  data?: { url?: string };
};

/** Single validated path for uploading an image; no secret credentials. */
export async function uploadImageBlob(blob: Blob, fileName: string): Promise<string> {
  if (!env.IMGBB_API_KEY.trim()) throw new Error('圖片空間金鑰尚未在建置環境中設定');
  const address = new URL(env.IMGBB_UPLOAD_URL || 'https://api.imgbb.com/1/upload');
  if (address.protocol !== 'https:') throw new Error('圖片上傳網址必須使用 HTTPS');
  address.searchParams.set('key', env.IMGBB_API_KEY.trim());
  address.searchParams.set('expiration', String(IMAGE_EXPIRATION_SECONDS));

  const form = new FormData();
  // Canvas always emits JPEG even if the original was HEIC, PNG, or WEBP.
  // ImgBB also accepts raw base64 in a multipart field. Avoid binary multipart
  // interpretation failures (HTTP 400 / code 415) from the upstream service.
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return reject(new Error('圖片編碼失敗'));
      const comma = reader.result.indexOf(',');
      if (comma < 0) return reject(new Error('圖片編碼失敗'));
      resolve(reader.result.slice(comma + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('圖片編碼失敗'));
    reader.readAsDataURL(blob);
  });
  form.append('image', base64);
  form.append('name', fileName.replace(/\.[^.]+$/, '') + '.jpg');
  const response = await fetch(address.href, { method: 'POST', body: form, signal: AbortSignal.timeout(20000) });
  let payload: ImgBBResponse;
  try {
    payload = JSON.parse(await response.text()) as ImgBBResponse;
  } catch {
    throw new Error(`圖片服務回傳非 JSON 內容（HTTP ${response.status}）`);
  }
  if (!response.ok || !payload?.success) {
    throw new Error(payload?.error?.message || `圖片服務回傳 ${response.status}`);
  }
  if (!payload.data?.url) throw new Error('圖片服務未提供圖片網址');
  let imageUrl: URL;
  try {
    imageUrl = new URL(payload.data.url);
  } catch {
    throw new Error('圖片服務回傳無效圖片網址');
  }
  if (imageUrl.protocol !== 'https:') throw new Error('圖片服務回傳不安全的連結');
  return imageUrl.href;
}
