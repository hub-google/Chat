'use client';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, MapPin } from 'lucide-react';

export type PeerProfile = { gender: string | null; age: number | null; city: string | null; bio: string | null; ip_area?: string | null };
export const IP_AREA_HINT = '依網路 IP 推估，可能受行動網路、VPN 及資料庫誤差影響，並非實際所在地。';

export function safeIpArea(area: unknown): string {
  if (typeof area !== 'string') return '未知地區';
  const parts = area.split('・');
  if (parts.length > 2 || parts.some(part => !/^[\p{L} .’'-]{1,64}$/u.test(part) || !part.trim())) return '未知地區';
  return area;
}

export function PeerLocationBadge({ area }: { area?: string | null }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape); };
  }, [open]);
  return <div ref={root} className="peer-ip-area" onDoubleClick={event => event.stopPropagation()}>
    <button type="button" className="peer-ip-trigger" aria-expanded={open} aria-label={`IP 推估地區：${safeIpArea(area)}`} onClick={() => setOpen(value => !value)} title={IP_AREA_HINT}>
      <MapPin size={16} aria-hidden="true" />
      <div className="peer-ip-copy"><small>IP 推估地區</small><strong>{safeIpArea(area)}</strong></div>
    </button>
    {open && <div className="peer-ip-hint" role="status">{IP_AREA_HINT}</div>}
  </div>;
}

export function PeerProfileCard({ profile, distanceKm }: { profile: PeerProfile; distanceKm: number | null }) {
  const [expanded, setExpanded] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    timer.current = setTimeout(() => { setExpanded(false); timer.current = null; }, 10000);
    return () => { if (timer.current !== null) clearTimeout(timer.current); };
  }, []);
  const toggle = () => {
    if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
    setExpanded(value => !value);
  };
  const items = [
    profile.gender === 'male' ? '男生' : profile.gender === 'female' ? '女生' : null,
    profile.age ? `${profile.age} 歲` : null,
    profile.city,
    distanceKm === null ? '距離未提供（其中一方未取得定位）' : `距離約 ${distanceKm < 1 ? '< 1' : distanceKm.toFixed(1)} km`,
  ].filter(Boolean);
  return <section className={`peer-card ${expanded ? '' : 'peer-card-collapsed'}`}>
    <button type="button" className="peer-profile-toggle" aria-expanded={expanded} aria-controls="peer-profile-details" onClick={toggle}>
      <span>對方檔案</span>
      <span className="peer-profile-action">{expanded ? '收合' : '展開對方資訊'} {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</span>
    </button>
    <div id="peer-profile-details" hidden={!expanded}>
      <div className="peer-profile-tags">{items.map((item, i) => <span key={i}>{item}</span>)}</div>
      {profile.bio && <div className="peer-profile-bio">「{profile.bio}」</div>}
    </div>
  </section>;
}
