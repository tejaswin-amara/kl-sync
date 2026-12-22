import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

function buildCspHeader(nonce: string, upgradeInsecure: boolean): string {
  const isDev = process.env.NODE_ENV === 'development';
  const scriptSrc = [
    "'self'",
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    "'wasm-unsafe-eval'",
    ...(isDev ? ["'unsafe-eval'"] : []),
  ].join(' ');

  const directives = [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    `script-src ${scriptSrc}`,
    "connect-src 'self' https://newerp.kluniversity.in https://cdn.jsdelivr.net",
    "worker-src 'self' blob:",
    ...(upgradeInsecure ? ['upgrade-insecure-requests'] : []),
  ];

  return directives.join('; ');
}

export function proxy(request: NextRequest) {
  const { pathname, protocol } = request.nextUrl;

  if (pathname.startsWith('/dashboard')) {
    const sessionCookie = request.cookies.get('kl_erp_session');
    // Reject missing and legacy/plain session cookies before the dashboard shell renders.
    if (!sessionCookie?.value || !sessionCookie.value.startsWith('enc.')) {
      return NextResponse.redirect(new URL('/', request.url));
    }
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const upgradeInsecure = protocol === 'https:' || process.env.VERCEL === '1';
  const csp = buildCspHeader(nonce, upgradeInsecure);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set('Content-Security-Policy', csp);
  if (pathname.startsWith('/api/')) {
    response.headers.delete('Access-Control-Allow-Origin');
  }

  return response;
}

export default proxy;

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|sw.js|manifest.json|.*\\.(?:png|webp|svg|ico|jpg|jpeg|woff2)$).*)',
  ],
};
