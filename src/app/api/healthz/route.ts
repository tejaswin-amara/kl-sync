import { NextResponse } from 'next/server';
import { getStoreMode } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function GET() {
  const store = getStoreMode();
  const isUnconfigured = store === 'unconfigured';

  return NextResponse.json(
    {
      status: isUnconfigured ? 'degraded' : 'ok',
      store,
      uptimeSec: Math.floor(process.uptime()),
    },
    {
      status: isUnconfigured ? 503 : 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}
