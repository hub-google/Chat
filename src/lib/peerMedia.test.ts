import { describe, expect, it } from 'vitest';
import { validHeader, IMAGE_MAX, VIDEO_MAX } from './peerMedia';
const id='d5b0a6ed-b631-45a3-b990-000000000001';
describe('P2P media header bounds',()=>{
  it('allows only supported media with bounded sizes',()=>{
    expect(validHeader({id,mime:'image/jpeg',size:IMAGE_MAX})).toBe(true);
    expect(validHeader({id,mime:'video/mp4',size:VIDEO_MAX})).toBe(true);
    expect(validHeader({id,mime:'video/webm',size:VIDEO_MAX+1})).toBe(false);
    expect(validHeader({id,mime:'image/webp',size:IMAGE_MAX+1})).toBe(false);
    expect(validHeader({id,mime:'application/pdf',size:100})).toBe(false);
    expect(validHeader({id,mime:'image/svg+xml',size:100})).toBe(false);
    expect(validHeader({id,mime:'video/mp4',size:-1})).toBe(false);
    expect(validHeader({id:'invalid',mime:'image/jpeg',size:10})).toBe(false);
  });
});
