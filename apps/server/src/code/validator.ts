import { execFile } from 'node:child_process';
import { join, posix } from 'node:path';
import type { Branch, BranchFile, ValidationResult } from '../types.js';

interface GeneratedBundleLike {
  kind: 'static' | 'node';
  entry: string;
  files: BranchFile[];
}

function runCheck(filePath: string): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--check', filePath],
      { timeout: 6_000, windowsHide: true, env: { PATH: process.env.PATH ?? '' } },
      (error, _stdout, stderr) => {
        if (error) {
          resolve({ ok: false, detail: (stderr || error.message).slice(0, 700) });
        } else {
          resolve({ ok: true, detail: 'синтаксис корректен' });
        }
      },
    );
  });
}

function localAssetRefs(html: string): string[] {
  const refs: string[] = [];
  const patterns = [/<script[^>]+src=["']([^"']+)["']/gi, /<link[^>]+href=["']([^"']+)["']/gi, /<img[^>]+src=["']([^"']+)["']/gi];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html)) !== null) {
      const value = match[1];
      if (!value) continue;
      if (/^(?:https?:)?\/\//i.test(value) || value.startsWith('data:') || value.startsWith('#')) continue;
      refs.push(value);
    }
  }
  return refs;
}

export function validateBundle(bundle: GeneratedBundleLike): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const checks: ValidationResult['checks'] = [];
  const paths = new Set(bundle.files.map((file) => file.path));

  checks.push({ name: 'files', ok: bundle.files.length > 0, detail: `${bundle.files.length} файлов` });
  if (!paths.has(bundle.entry)) errors.push(`Точка входа ${bundle.entry} отсутствует`);

  if (bundle.kind === 'static') {
    const html = bundle.files.find((file) => file.path === bundle.entry)?.content ?? '';
    const hasHtml = /<html[\s>]/i.test(html) && /<\/html>/i.test(html) && /<body[\s>]/i.test(html);
    checks.push({ name: 'html', ok: hasHtml, detail: hasHtml ? 'HTML-документ корректен' : 'Нет doctype/html/body' });
    if (!hasHtml) errors.push('HTML-документ неполный');
    if (!/<title>[\s\S]*?<\/title>/i.test(html)) warnings.push('В HTML нет <title>');

    const missing: string[] = [];
    for (const ref of localAssetRefs(html)) {
      if (ref.startsWith('/')) {
        if (!paths.has(ref.slice(1))) missing.push(ref);
      } else {
        const resolved = posix.normalize(posix.join(posix.dirname(bundle.entry), ref)).replace(/^\.\//, '');
        if (!paths.has(resolved)) missing.push(ref);
      }
    }
    checks.push({
      name: 'assets',
      ok: missing.length === 0,
      detail: missing.length ? `не найдены: ${missing.join(', ')}` : 'все локальные ассеты на месте',
    });
    if (missing.length > 0) errors.push(`Нет локальных файлов: ${missing.join(', ')}`);
  }

  if (bundle.kind === 'node') {
    const pkg = bundle.files.find((file) => file.path === 'package.json');
    if (!pkg) warnings.push('package.json отсутствует — sandbox запустит entry напрямую');
    else {
      try {
        const parsed = JSON.parse(pkg.content) as { dependencies?: Record<string, string>; scripts?: Record<string, string> };
        if (parsed.dependencies && Object.keys(parsed.dependencies).length > 0) {
          warnings.push('Внешние npm-зависимости не устанавливаются в изолированной песочнице');
        }
        checks.push({ name: 'package', ok: true, detail: 'package.json валиден' });
      } catch {
        errors.push('package.json содержит невалидный JSON');
      }
    }
    const entry = bundle.files.find((file) => file.path === bundle.entry);
    if (entry && !/process\.env\.PORT/.test(entry.content)) {
      warnings.push('Сервер не читает process.env.PORT — порт может не совпасть с пробросом');
    }
  }

  const external = bundle.files.filter((file) => /https?:\/\/(?!localhost|127\.0\.0\.1)/i.test(file.content));
  if (external.length > 0) {
    warnings.push(`Внешние URL в ${external.length} файлах будут заблокированы CSP превью`);
  }
  if (bundle.files.some((file) => /\beval\s*\(/.test(file.content))) warnings.push('Используется eval(); превью разрешает его только в sandboxed iframe');

  for (const file of bundle.files) {
    if (/\.(json)$/i.test(file.path)) {
      try {
        JSON.parse(file.content);
      } catch {
        errors.push(`${file.path}: невалидный JSON`);
      }
    }
    if (/\.css$/i.test(file.path)) {
      const opens = (file.content.match(/{/g) ?? []).length;
      const closes = (file.content.match(/}/g) ?? []).length;
      if (opens !== closes) errors.push(`${file.path}: несбалансированные фигурные скобки (${opens}/${closes})`);
    }
    if (file.content.length > 500_000) errors.push(`${file.path}: файл больше 500 КБ`);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    checks,
  };
}

export async function validateSyntax(bundle: GeneratedBundleLike, branchDir: string): Promise<ValidationResult> {
  const result = validateBundle(bundle);
  const jsFiles = bundle.files.filter((file) => /\.(js|mjs|cjs)$/i.test(file.path));
  for (const file of jsFiles.slice(0, 12)) {
    const check = await runCheck(join(branchDir, file.path));
    result.checks.push({ name: `syntax:${file.path}`, ok: check.ok, detail: check.detail });
    if (!check.ok) {
      result.ok = false;
      result.errors.push(`${file.path}: ${check.detail.split('\n').slice(0, 2).join(' ')}`);
    }
  }
  return result;
}

export function scoreBranch(branch: Branch): number {
  if (!branch.validation) return 0;
  let score = branch.validation.ok ? 55 : 10;
  if (branch.review) score += Math.max(0, Math.min(100, branch.review.score)) * 0.35;
  else score += 12;
  if (branch.review && branch.review.bugs.length === 0) score += 6;
  if (branch.kind === 'static') score += 4;
  if (branch.files.length >= 2) score += 3;
  if (branch.error) score -= 8;
  if (branch.repairRound > 0) score -= 2;
  return Math.round(Math.max(0, Math.min(100, score)));
}
