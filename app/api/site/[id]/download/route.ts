import JSZip from 'jszip';
import { promises as fs } from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';

import { isReactViteBlockOutput, syncReactViteGeneratedSite } from '../../../../../lib/generated-site';
import { GeneratedSiteMeta, getAdminCookieName } from '../../../../../lib/site-admin';
import {
  getAuthenticatedSiteAdminFromCookies,
  getMainUserCookieValueFromCookieHeader,
} from '../../../../../lib/site-admin-users';

const GENERATED_ROOT = path.join(process.cwd(), 'generated');
const ROOT_EXPORT_FILES = [
  'README.md',
  'package.json',
  'index.html',
  'postcss.config.js',
  'tailwind.config.js',
  'tsconfig.json',
  'vite.config.ts',
];
const DIRECTORY_EXPORTS = ['src'];

interface RouteContext {
  params: { id: string };
}

async function ensureAuthorized(req: NextRequest, siteId: string) {
  const metaPath = path.join(GENERATED_ROOT, siteId, 'meta.json');
  const rawMeta = await fs.readFile(metaPath, 'utf8');
  const meta = JSON.parse(rawMeta) as GeneratedSiteMeta;
  const cookieValue = req.cookies.get(getAdminCookieName(siteId))?.value;
  const admin = await getAuthenticatedSiteAdminFromCookies(
    siteId,
    cookieValue,
    getMainUserCookieValueFromCookieHeader(req.headers.get('cookie') || '')
  );
  const allowed = Boolean(admin && (admin.role === 'admin' || admin.role === 'editor'));

  return { meta, allowed };
}

async function addFileIfPresent(zip: JSZip, siteDir: string, relativePath: string) {
  try {
    const content = await fs.readFile(path.join(siteDir, relativePath));
    zip.file(relativePath.replace(/\\/g, '/'), content);
  } catch {
    // Ignore missing optional files.
  }
}

async function addDirectory(zip: JSZip, absoluteDir: string, relativeDir: string) {
  const entries = await fs.readdir(absoluteDir, { withFileTypes: true });

  await Promise.all(
    entries.map(async (entry) => {
      const absolutePath = path.join(absoluteDir, entry.name);
      const relativePath = path.join(relativeDir, entry.name).replace(/\\/g, '/');

      if (entry.isDirectory()) {
        await addDirectory(zip, absolutePath, relativePath);
        return;
      }

      if (entry.isFile()) {
        const content = await fs.readFile(absolutePath);
        zip.file(relativePath, content);
      }
    })
  );
}

export async function GET(req: NextRequest, { params }: RouteContext) {
  const siteDir = path.join(GENERATED_ROOT, params.id);
  const contentPath = path.join(siteDir, 'content.json');

  try {
    const { allowed, meta } = await ensureAuthorized(req, params.id);
    if (!allowed) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (!isReactViteBlockOutput(meta)) {
      return NextResponse.json(
        { error: 'Downloadable app packages are only available for React/Vite generated sites.' },
        { status: 409 }
      );
    }

    const rawContent = await fs.readFile(contentPath, 'utf8');
    await syncReactViteGeneratedSite(siteDir, JSON.parse(rawContent), meta);

    const zip = new JSZip();

    await Promise.all(ROOT_EXPORT_FILES.map((relativePath) => addFileIfPresent(zip, siteDir, relativePath)));

    for (const directory of DIRECTORY_EXPORTS) {
      const absoluteDir = path.join(siteDir, directory);
      try {
        await addDirectory(zip, absoluteDir, directory);
      } catch {
        // Ignore missing directories.
      }
    }

    const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });

    return new NextResponse(archive, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${params.id}.zip"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Failed to build site archive' },
      { status: 500 }
    );
  }
}