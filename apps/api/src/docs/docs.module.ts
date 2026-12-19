import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Controller, Get, Header, Inject, Module, NotFoundException, Param, StreamableFile } from '@nestjs/common';
import { CONFIG, type AppConfig } from '../config/config';
import { buildOpenApi } from './openapi';

// The page's fonts and icons, by name. Only these are served: a name is looked up, never joined into a path.
const FONTS = ['manrope-latin-400-normal', 'manrope-latin-500-normal', 'manrope-latin-600-normal', 'manrope-latin-700-normal', 'ibm-plex-mono-latin-400-normal', 'ibm-plex-mono-latin-500-normal'];
const BRAND: Record<string, string> = { 'favicon.svg': 'image/svg+xml', 'favicon-32.png': 'image/png', 'apple-touch-icon.png': 'image/png' };
// Where a partner signs in and where links live, when the environment does not say.
const DEFAULT_CONSOLE = { production: 'https://pay.proxia-digital.com', sandbox: 'https://sandbox.pay.proxia-digital.com' } as const;
const DEFAULT_PAYLINK = { production: 'https://paylink.proxia-digital.com', sandbox: 'https://sandbox-paylink.proxia-digital.com' } as const;

/** Keeps the `<!--if ENV-->…<!--end-->` blocks written for this environment and drops the others. */
export function forEnvironment(html: string, env: 'production' | 'sandbox'): string {
  return html.replace(/<!--if (production|sandbox)-->([\s\S]*?)<!--end-->/g, (_, blockEnv: string, body: string) => (blockEnv === env ? body : ''));
}

/**
 * The integration guide and the interface specification, served by the API itself (spec 7.5).
 * Both are derived at start from what this process validates with, so what a product reads at
 * /docs is the interface of the version answering it — there is no publication step to forget.
 * The reference renderer is served from this process too: a payment host loads no third-party script.
 */
// Served at /docs and at /v1/docs: integrators look for the reference beside the base URL they were
// given, which ends in /v1. The page's links are absolute, so it renders the same at either address.
@Controller(['docs', 'v1/docs'])
export class DocsController {
  private readonly page: string;
  private readonly linksPage: string;
  private readonly spec: string;
  private readonly renderer: string;
  private readonly fonts = new Map<string, Buffer>();
  private readonly brandFiles = new Map<string, Buffer>();

  constructor(@Inject(CONFIG) config: Pick<AppConfig, 'PROXIAPAY_ENV' | 'PUBLIC_BASE_URL' | 'PAYLINK_BASE_URL'>) {
    const env = config.PROXIAPAY_ENV;
    const doc = buildOpenApi(env);
    this.spec = JSON.stringify(doc);
    const asset = (name: string) => readFileSync(join(__dirname, '..', '..', 'assets', name), 'utf8');
    // One stylesheet for both pages, inlined so each page is a single response.
    const style = asset('docs.css');
    this.page = asset('docs.html')
      .replace('{{STYLE}}', () => style)
      .replaceAll('{{ENV}}', env)
      .replaceAll('{{SERVER}}', doc.servers[0]?.url ?? '')
      .replaceAll('{{VERSION}}', doc.info.version);
    // The no-code guide for partners: what a link is, how to make one and put it on a website.
    this.linksPage = forEnvironment(asset('payment-links.html'), env)
      .replace('{{STYLE}}', () => style)
      .replaceAll('{{ENV}}', env)
      .replaceAll('{{CONSOLE}}', (config.PUBLIC_BASE_URL ?? DEFAULT_CONSOLE[env]).replace(/\/+$/, ''))
      .replaceAll('{{PAYLINK}}', (config.PAYLINK_BASE_URL ?? DEFAULT_PAYLINK[env]).replace(/\/+$/, ''));
    this.renderer = readFileSync(require.resolve('redoc/bundles/redoc.standalone.js'), 'utf8');
    for (const name of FONTS) {
      const pkg = name.startsWith('manrope') ? '@fontsource/manrope' : '@fontsource/ibm-plex-mono';
      this.fonts.set(`${name}.woff2`, readFileSync(require.resolve(`${pkg}/files/${name}.woff2`)));
    }
    for (const file of Object.keys(BRAND)) this.brandFiles.set(file, readFileSync(join(__dirname, '..', '..', 'assets', 'brand', file)));
  }

  @Get()
  @Header('content-type', 'text/html; charset=utf-8')
  @Header('cache-control', 'public, max-age=300')
  guide(): string {
    return this.page;
  }

  @Get('payment-links')
  @Header('content-type', 'text/html; charset=utf-8')
  @Header('cache-control', 'public, max-age=300')
  paymentLinks(): string {
    return this.linksPage;
  }

  @Get('openapi.json')
  @Header('content-type', 'application/json; charset=utf-8')
  @Header('cache-control', 'public, max-age=300')
  openapi(): string {
    return this.spec;
  }

  @Get('fonts/:file')
  @Header('cache-control', 'public, max-age=86400')
  font(@Param('file') file: string): StreamableFile {
    const buf = this.fonts.get(file);
    if (!buf) throw new NotFoundException();
    return new StreamableFile(buf, { type: 'font/woff2' });
  }

  @Get('brand/:file')
  @Header('cache-control', 'public, max-age=86400')
  brand(@Param('file') file: string): StreamableFile {
    const buf = this.brandFiles.get(file);
    if (!buf) throw new NotFoundException();
    return new StreamableFile(buf, { type: BRAND[file] });
  }

  @Get('redoc.standalone.js')
  @Header('content-type', 'application/javascript; charset=utf-8')
  @Header('cache-control', 'public, max-age=86400')
  redoc(): string {
    return this.renderer;
  }
}

@Module({ controllers: [DocsController] })
export class DocsModule {}
