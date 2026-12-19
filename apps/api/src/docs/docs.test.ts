import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { buildOpenApi } from './openapi';
import { DocsController } from './docs.module';

describe('the interface specification', () => {
  it('describes the nine project operations against the environment\'s own server', () => {
    const sandbox = buildOpenApi('sandbox');
    const production = buildOpenApi('production');
    expect(Object.keys(sandbox.paths).sort()).toEqual(['/auth/tokens', '/balances', '/collections', '/disbursements', '/previews', '/settings', '/transactions', '/transactions/{reference}', '/transactions/{reference}/code']);
    expect(sandbox.servers[0]!.url).toBe('https://sandbox.pay.proxia-digital.com/v1');
    expect(production.servers[0]!.url).toBe('https://pay.proxia-digital.com/v1');
    expect(Object.keys(production.paths)).toEqual(Object.keys(sandbox.paths));
  });
});

describe('/docs', () => {
  const docs = new DocsController({ PROXIAPAY_ENV: 'sandbox' });

  it('serves the guide with the environment and server filled in, and every onboarding step present', () => {
    const html = docs.guide();
    for (const id of ['project', 'tokens', 'settings', 'payment', 'payer', 'notifications', 'errors', 'sandbox', 'golive', 'reference']) expect(html).toContain(`id="${id}"`);
    expect(html).toContain('https://sandbox.pay.proxia-digital.com/v1');
    expect(html).not.toContain('{{');
    // The renderer is this process's own copy, never a third-party host.
    expect(html).toContain('src="/docs/redoc.standalone.js"');
    expect(html).not.toMatch(/https?:\/\/cdn\./);
  });

  it('serves its own fonts and brand files, and nothing outside the list', () => {
    expect(docs.font('manrope-latin-600-normal.woff2').getHeaders().type).toBe('font/woff2');
    expect(docs.brand('favicon.svg').getHeaders().type).toBe('image/svg+xml');
    expect(docs.brand('apple-touch-icon.png').getHeaders().type).toBe('image/png');
    for (const bad of ['../package.json', '..%2Fpackage.json', 'manrope-latin-900-normal.woff2', ''])
      expect(() => docs.font(bad)).toThrow(NotFoundException);
    expect(() => docs.brand('../docs.html')).toThrow(NotFoundException);
  });

  it('wears the identity: own fonts, the mark, the favicon, the sandbox ribbon', () => {
    const html = docs.guide();
    expect(html).toContain('/docs/fonts/manrope-latin-400-normal.woff2');
    expect(html).toContain('/docs/fonts/ibm-plex-mono-latin-400-normal.woff2');
    expect(html).toContain('href="/docs/brand/favicon.svg"');
    expect(html).toMatch(/<svg[^>]*aria-label="ProxiaPay"/);
    expect(html).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
    expect(html).toContain('data-env="sandbox"');
  });

  it('puts ink wherever a coloured theme would put its accent: controls and selected text', () => {
    const html = docs.guide();
    expect(html).toMatch(/accent-color: var\(--ink\)/);
    expect(html).toMatch(/::selection \{[^}]*background: var\(--ink\)/);
  });

  it('sets the reference renderer\'s own controls in Manrope too, not its Verdana and Arial defaults', () => {
    expect(docs.guide()).toMatch(/#redoc \.operation-type, #redoc button \{[^}]*font-family: var\(--sans\)/);
  });

  it('serves the specification it built and the renderer it ships', () => {
    const spec = JSON.parse(docs.openapi()) as { openapi: string; paths: Record<string, unknown> };
    expect(spec.openapi).toBe('3.0.3');
    expect(Object.keys(spec.paths)).toHaveLength(9);
    expect(docs.redoc().length).toBeGreaterThan(100_000);
  });
});

describe('/docs/payment-links', () => {
  const sandbox = new DocsController({ PROXIAPAY_ENV: 'sandbox', PUBLIC_BASE_URL: 'https://sandbox.pay.proxia-digital.com', PAYLINK_BASE_URL: 'https://sandbox-paylink.proxia-digital.com' });
  const production = new DocsController({ PROXIAPAY_ENV: 'production', PUBLIC_BASE_URL: 'https://pay.proxia-digital.com', PAYLINK_BASE_URL: 'https://paylink.proxia-digital.com' });

  it('walks a partner from sign-in to a link on their website, with no code', () => {
    const html = sandbox.paymentLinks();
    for (const id of ['signin', 'brand', 'create', 'website', 'payer', 'follow', 'test', 'golive']) expect(html).toContain(`id="${id}"`);
    expect(html).toContain('https://sandbox.pay.proxia-digital.com');
    expect(html).toContain('https://sandbox-paylink.proxia-digital.com/YOUR_CODE');
    expect(html).not.toMatch(/\{\{|<!--if|<!--end/);
  });

  it('shows the simulator numbers on the sandbox only, and production addresses in production', () => {
    expect(sandbox.paymentLinks()).toMatch(/<td><code>01<\/code><\/td>/);
    const prod = production.paymentLinks();
    expect(prod).not.toMatch(/<td><code>01<\/code><\/td>/);
    expect(prod).toContain('https://paylink.proxia-digital.com/YOUR_CODE');
    expect(prod).not.toContain('sandbox-paylink');
    expect(prod).toContain('data-env="production"');
  });

  it('wears the same identity as the integration guide', () => {
    const html = sandbox.paymentLinks();
    expect(html).toContain('/docs/fonts/manrope-latin-400-normal.woff2');
    expect(html).toContain('href="/docs/brand/favicon.svg"');
    expect(html).toMatch(/<svg[^>]*aria-label="ProxiaPay"/);
    expect(html).toMatch(/accent-color: var\(--ink\)/);
    expect(html).not.toMatch(/https?:\/\/(cdn\.|fonts\.)/);
  });

  it('lets wide code and tables scroll inside a narrow screen instead of pushing the text off it', () => {
    // A plain 1fr track grows to the widest <pre>; minmax(0, 1fr) keeps the column to the screen.
    for (const html of [sandbox.paymentLinks(), sandbox.guide()]) expect(html).toMatch(/max-width: 860px\) \{ \.layout \{ grid-template-columns: minmax\(0, 1fr\)/);
  });

  it('falls back to the environment\'s own addresses when they are not configured', () => {
    const bare = new DocsController({ PROXIAPAY_ENV: 'production' });
    expect(bare.paymentLinks()).toContain('https://paylink.proxia-digital.com/YOUR_CODE');
    expect(bare.paymentLinks()).toContain('https://pay.proxia-digital.com');
  });

  it('is linked from the integration guide', () => {
    expect(sandbox.guide()).toContain('href="/docs/payment-links"');
  });
});

describe('where the documentation is served', () => {
  it('answers under /v1 as well, beside the interface it documents', () => {
    // Integrators look for the reference next to the base URL they were given, which ends in /v1.
    // The page's own links are absolute (/docs/…), so it renders the same at either address.
    expect(Reflect.getMetadata('path', DocsController)).toEqual(['docs', 'v1/docs']);
  });
});
