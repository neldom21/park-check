// Gate for device enrollment. Without it, anyone who found /api/push/subscribe
// could register a device and receive the car's location with every alert.
import { timingSafeEqual } from 'node:crypto';

export function validEnrollCode(code) {
  const want = process.env.PUSH_ENROLL_CODE;
  if (!want || typeof code !== 'string') return false;
  const a = Buffer.from(code.trim());
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}
