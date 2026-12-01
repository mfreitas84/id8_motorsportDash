#!/usr/bin/env python3
"""Copy the MGU App Kit (cauliflowermossgrape/idrive7-apps, MIT) into ./kit at one pinned commit.

    python tools/sync_kit.py <path-to-idrive7-apps-clone>             # kit only (what git tracks)
    python tools/sync_kit.py <path-to-idrive7-apps-clone> --with-emu  # also the live emulator (local only)

Why vendored, not a submodule: an MGU Store "repo tree" source is built on the head unit from this
repository's files (mgu-repo.json), and the kit's build.py expects kit/ next to apps/.

What is left out, and why:
  kit/renderd/                     the GPU renderer's source (GPL-3.0). The car already runs it
                                   (installed by MGU Store); apps only talk to it over a socket.
  kit/emu/                         the emulator's draw engine is that renderer compiled to WebAssembly
                                   (GPL-3.0). --with-emu copies it for local use; .gitignore keeps it out.
  kit/icons/                       the upstream apps' tile icons.
  kit/tools/test_*, fixtures/      tests for the upstream apps (they need apps/ we don't have).
  kit/localization/diagnostic-full.{ru,zh-CN}.json   26 MB of fault-text translations, used only by
                                   --language ru / zh-CN builds of the Fault Scanner.

Everything copied keeps its MIT licence: kit/LICENSE is upstream's, kit/UPSTREAM.md records the commit.

Local patches (PATCHES below) are applied after every copy and listed in kit/UPSTREAM.md. Each is an
exact text replacement: if upstream changed the spot, the sync stops and says so instead of guessing.
"""
import os, shutil, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..'))
DEST = os.path.join(ROOT, 'kit')

SKIP_DIRS = {'renderd', 'emu', 'icons', 'fixtures', '__pycache__', '.font-cache'}

# (file under kit/, exact text upstream has, what replaces it, why)
PATCHES = [
    ('runtime/mgu.js',
     'function fileLog(level, msg) {\n    try {\n',
     "function fileLog(level, msg) {\n    if (process.env.MGU_FILE_LOG === 'off') return;   // [id8 patch] the app's Logging = Off: write no log file\n    try {\n",
     "lets an app switch the kit's data/<id>.log off completely (Settings > Logging = Off)"),
    ('runtime/gauges.js',
     '/** Badges right-aligned at xr (right edge), top y, height h, text size. Returns the left edge. */\nfunction badgeRow(',
     "/* [id8 patch] a badge may be a picture: one glyph of an app's own font (fonts.register), { image: { font, ch,\n * w, h, sizes: [{ w, h }] } }: the size made for the bar height, drawn 1:1, as wide as its aspect. A glyph, not a\n * pixel image: mgu-render/1 (the Store's renderer) takes font atlases but no pixel images. */\nfunction badgePic(im, h) { return im && im.sizes ? im.sizes.find((s) => s.h === Math.round(h)) || im : im; }\nfunction badgeW(cv, b, h, size, opt) {\n    const im = badgePic(b.image, h);\n    return im ? Math.round(h * im.w / im.h) : Math.max(h * 3.5, cv.textWidth(b.text, size, opt) + h);\n}\nfunction badgeImage(cv, im, x, y, w, h, c) {\n    cv.text(im.ch, x, y + h, h, c, { font: im.font, literal: true });\n}\n/** Badges right-aligned at xr (right edge), top y, height h, text size. Returns the left edge. */\nfunction badgeRow(",
     "header badges can be a picture: a glyph of an app font ({ image: { font, ch, w, h, sizes } }, the size made for the bar height drawn 1:1): Track Dash's mini logo at the right end of the menu bar"),
    ('runtime/gauges.js',
     '        const bw = Math.max(h * 3.5, cv.textWidth(b.text, size, opt) + h), c = t[b.color] || b.color || t.warn;\n        cv.roundRect(bx - bw, y, bw, h, h * 0.2, withAlpha(c, 0.2));\n        cv.text(b.text, bx - bw / 2, y + h / 2 + size * 0.36, size, c, opt);\n',
     '        const bw = badgeW(cv, b, h, size, opt), c = t[b.color] || b.color || t.warn;   // [id8 patch] picture badges\n        if (b.image) badgeImage(cv, b.image, bx - bw, y, bw, h, t[b.color] || b.color || t.text);\n        else {\n            cv.roundRect(bx - bw, y, bw, h, h * 0.2, withAlpha(c, 0.2));\n            cv.text(b.text, bx - bw / 2, y + h / 2 + size * 0.36, size, c, opt);\n        }\n',
     "header badges can be a picture: a glyph of an app font ({ image: { font, ch, w, h, sizes } }, the size made for the bar height drawn 1:1): Track Dash's mini logo at the right end of the menu bar"),
    ('runtime/gauges.js',
     '    const badgesW = live.reduce((a, b) => a + Math.max(24 * 3.5, cv.textWidth(b.text, 18, opt) + 24) + 24 * 0.4, 0);\n',
     '    const badgesW = live.reduce((a, b) => a + badgeW(cv, b, 24, 18, opt) + 24 * 0.4, 0);   // [id8 patch] picture badges\n',
     "header badges can be a picture: a glyph of an app font ({ image: { font, ch, w, h, sizes } }, the size made for the bar height drawn 1:1): Track Dash's mini logo at the right end of the menu bar"),
    ('runtime/gauges.js',
     '    const bws = (badges || []).map((b) => Math.max(bh * 3.5, cv.textWidth(b.text, bsize, bopt) + bh));\n',
     '    const bws = (badges || []).map((b) => badgeW(cv, b, bh, bsize, bopt));   // [id8 patch] picture badges\n',
     "header badges can be a picture: a glyph of an app font ({ image: { font, ch, w, h, sizes } }, the size made for the bar height drawn 1:1): Track Dash's mini logo at the right end of the menu bar"),
    ('runtime/fonts.js',
     '/** Smallest baked size >= requested (downscaling looks better), else largest. */\n',
     "/**\n * [id8 patch] An app's own family, from memory instead of a fonts/*.json file: j = { cacheKey, sizes: [{ size, ascent,\n * descent, atlasW, atlasH, alpha (zlib + base64), glyphs }] }, as the baked files. (Track Dash: its logos as glyphs.)\n */\nfunction register(name, j) {\n    families[name] = j.sizes.map((s) => ({\n        size: s.size, ascent: s.ascent, descent: s.descent, atlasW: s.atlasW, atlasH: s.atlasH,\n        glyphs: s.glyphs, _alpha: s.alpha, alpha: null, family: name, cacheKey: j.cacheKey || '',\n    }));\n}\n\n/** Smallest baked size >= requested (downscaling looks better), else largest. */\n",
     'an app can add its own glyph-atlas family from memory (fonts.register): Track Dash draws its logos as glyphs'),
    ('runtime/fonts.js',
     'module.exports = { get, has, measure, piece, PIECE_H };',
     'module.exports = { get, has, measure, piece, PIECE_H, register };   // [id8 patch] register',
     'an app can add its own glyph-atlas family from memory (fonts.register): Track Dash draws its logos as glyphs'),
    ('runtime/gauges.js',
     '    end = Math.min(x + w, end + (badgesW ? 12 + badgesW : 0) + 16);\n',
     "    // [id8 patch] a badge with right: true: the badges at the right end of the room given (x + w, which stops left of\n    // the HMI's status icons), the header as wide as that\n    const toRight = (badges || []).some((b) => b && b.right);\n    end = toRight ? x + w : Math.min(x + w, end + (badgesW ? 12 + badgesW : 0) + 16);\n",
     "headers: a badge marked right: true puts the badges at the right end of the header's room (left of the HMI's status icons), not right after the tabs: Track Dash's version + mini logo"),
    ('runtime/gauges.js',
     '    if (badgesW) badgeRow(cv, t, tx + 12 + badgesW, y + (h - bh) / 2, bh, bsize, badges);\n',
     '    if (badgesW) badgeRow(cv, t, toRight ? x + w - 16 : tx + 12 + badgesW, y + (h - bh) / 2, bh, bsize, badges);   // [id8 patch] right\n',
     "headers: a badge marked right: true puts the badges at the right end of the header's room (left of the HMI's status icons), not right after the tabs: Track Dash's version + mini logo"),
]
SKIP_FILES = {'diagnostic-full.ru.json', 'diagnostic-full.zh-CN.json'}


def skip(rel):
    parts = rel.replace('\\', '/').split('/')
    name = parts[-1]
    if any(p in SKIP_DIRS for p in parts[:-1]) or name in SKIP_DIRS:
        return True
    if name in SKIP_FILES or name.endswith('.pyc'):
        return True
    if len(parts) >= 2 and parts[0] == 'tools' and name.startswith('test_'):
        return True
    return False


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    src_repo = os.path.abspath(sys.argv[1])
    with_emu = '--with-emu' in sys.argv[2:]
    src = os.path.join(src_repo, 'kit')
    if not os.path.isfile(os.path.join(src, 'runtime', 'mgu.js')):
        raise SystemExit('not an idrive7-apps clone: ' + src_repo)
    commit = subprocess.check_output(['git', '-C', src_repo, 'rev-parse', 'HEAD'], text=True).strip()
    date = subprocess.check_output(['git', '-C', src_repo, 'log', '-1', '--format=%cs'], text=True).strip()
    dirty = subprocess.check_output(['git', '-C', src_repo, 'status', '--porcelain', 'kit'], text=True).strip()
    if dirty:
        raise SystemExit('the clone has local changes under kit/; sync from a clean checkout')

    keep = {'UPSTREAM.md', 'LICENSE'}
    if os.path.isdir(DEST):
        for name in os.listdir(DEST):
            if name in keep or (name == 'emu' and not with_emu):
                continue
            p = os.path.join(DEST, name)
            shutil.rmtree(p) if os.path.isdir(p) else os.remove(p)
    os.makedirs(DEST, exist_ok=True)

    count = 0
    for d, dirs, files in os.walk(src):
        rel_dir = os.path.relpath(d, src)
        dirs[:] = [x for x in dirs if not skip(os.path.join(rel_dir, x))]
        for f in files:
            rel = os.path.normpath(os.path.join(rel_dir, f))
            if skip(rel):
                continue
            out = os.path.join(DEST, rel)
            os.makedirs(os.path.dirname(out), exist_ok=True)
            shutil.copy2(os.path.join(d, f), out)
            count += 1

    if with_emu:
        shutil.rmtree(os.path.join(DEST, 'emu'), ignore_errors=True)
        shutil.copytree(os.path.join(src, 'emu'), os.path.join(DEST, 'emu'))
        print('emulator copied to kit/emu (git-ignored: GPL-3.0, local use only)')

    applied = []
    for rel, old, new, why in PATCHES:
        f = os.path.join(DEST, rel)
        with open(f, encoding='utf-8', newline='') as fh:
            text = fh.read()
        if text.count(old) != 1:
            raise SystemExit('patch for %s no longer fits upstream (%s): update PATCHES in tools/sync_kit.py' % (rel, why))
        with open(f, 'w', encoding='utf-8', newline='') as fh:
            fh.write(text.replace(old, new))
        applied.append((rel, why))

    shutil.copy2(os.path.join(src_repo, 'LICENSE'), os.path.join(DEST, 'LICENSE'))
    with open(os.path.join(DEST, 'UPSTREAM.md'), 'w', encoding='utf-8', newline='\n') as fh:
        fh.write(
            '# Vendored MGU App Kit\n\n'
            'This folder is a copy of `kit/` from '
            '[cauliflowermossgrape/idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps), '
            'MIT License (see `LICENSE` here), Copyright (c) 2026 cauliflowermossgrape.\n\n'
            '| | |\n|---|---|\n'
            '| Commit | [`%s`](https://github.com/cauliflowermossgrape/idrive7-apps/tree/%s/kit) |\n'
            '| Date | %s |\n'
            '| Files | %d |\n\n'
            "Don't edit files here: change them upstream or in `apps/`, then re-run\n"
            '`python tools/sync_kit.py <idrive7-apps clone>`. What is left out and why is at the top of\n'
            '`tools/sync_kit.py` (the GPL-3.0 renderer and emulator, upstream icons and tests, and the\n'
            'ru / zh-CN fault-text databases).\n\n'
            '## Local patches (re-applied by every sync, marked `[id8 patch]` in the code)\n\n'
            % (commit, commit, date, count)
            + ''.join('- `kit/%s`: %s\n' % (rel, why) for rel, why in dict.fromkeys(applied)))   # one line per change
    print('kit/ synced from %s (%s): %d files' % (commit[:10], date, count))


if __name__ == '__main__':
    main()
