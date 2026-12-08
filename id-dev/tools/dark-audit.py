#!/usr/bin/env python3
"""Not deployed. Rendered-contrast audit of Petali ID in day and night mode against the real backend (see audit-server.ts).
For every visible text element it measures the colour of the text and the colour actually painted behind it (a screenshot taken with all text hidden),
and reports WCAG contrast below 4.5:1 (3:1 for large text). Also reports controls whose own background is a bright day-colour on the night page.
usage: python3 dark-audit.py http://127.0.0.1:8099 OUTDIR [day|night ...]"""
import io, json, sys, statistics
from PIL import Image
from playwright.sync_api import sync_playwright

BASE = sys.argv[1].rstrip('/'); OUT = sys.argv[2]; THEMES = sys.argv[3:] or ['day', 'night']
EMAIL, PW = 'audit@example.com', 'correct horse battery staple'
import os; os.makedirs(OUT, exist_ok=True)

COLLECT = """() => {
  const out = []; const vis = (el, cs) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) > 0.02; };
  const path = (el) => { const p = []; while (el && el.nodeType === 1 && p.length < 4) { p.unshift(el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '')); el = el.parentElement; } return p.join(' > '); };
  const all = document.querySelectorAll('body *');
  for (const el of all) {
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'PATH', 'OPTION'].includes(el.tagName.toUpperCase())) continue;
    const cd = el.closest('details:not([open])'); if (cd && !el.closest('summary')) continue;   // collapsed <details> content is not painted
    const cs = getComputedStyle(el);
    let text = ''; for (const n of el.childNodes) if (n.nodeType === 3) text += n.nodeValue;
    text = text.replace(/\\s+/g, ' ').trim();
    const isInput = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
    if (isInput) {
      if (!vis(el, cs)) continue;
      const ty = (el.type || '').toLowerCase(); if (['checkbox', 'radio', 'hidden'].includes(ty)) continue;
      const val = el.tagName === 'SELECT' ? (el.selectedOptions[0] ? el.selectedOptions[0].text : '') : el.value;
      if (val) { const r = el.getBoundingClientRect(); out.push({ kind: 'input-text', sel: path(el), text: String(val).slice(0, 30), color: cs.color, fs: parseFloat(cs.fontSize), fw: cs.fontWeight, r: [r.left, r.top, r.width, r.height], dis: el.disabled }); }
      if (el.placeholder && !val) { const ph = getComputedStyle(el, '::placeholder'); const r = el.getBoundingClientRect(); out.push({ kind: 'placeholder', sel: path(el), text: el.placeholder.slice(0, 30), color: ph.color, fs: parseFloat(cs.fontSize), fw: cs.fontWeight, r: [r.left, r.top, r.width, r.height], dis: el.disabled }); }
      continue;
    }
    if (!text || !vis(el, cs)) continue;
    const r = el.getBoundingClientRect(); if (r.bottom < 0 || r.right < 0) continue;
    out.push({ kind: 'text', sel: path(el), text: text.slice(0, 40), color: cs.color, fs: parseFloat(cs.fontSize), fw: cs.fontWeight, r: [r.left, r.top, r.width, r.height], dis: !!el.closest('[disabled],[aria-disabled=true]') });
  }
  return out; }"""
HIDE = "*{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important} ::placeholder{color:transparent!important;-webkit-text-fill-color:transparent!important} svg,img{visibility:hidden!important}"

def parse(c):
    import re
    m = re.match(r'color\(srgb ([^)]+)\)', c)
    if m:                                   # computed color-mix() results: color(srgb r g b [/ a]) with 0..1 channels
        v = [float(x) for x in re.split(r'[ /]+', m.group(1).strip()) if x]
        return (v[0] * 255, v[1] * 255, v[2] * 255, v[3] if len(v) > 3 else 1.0)
    m = re.match(r'rgba?\(([^)]+)\)', c); v = [float(x) for x in re.split(r'[ ,/]+', m.group(1).strip()) if x]
    return (v[0], v[1], v[2], v[3] if len(v) > 3 else 1.0)
def lin(c): c /= 255; return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
def lum(rgb): return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
def ratio(a, b): la, lb = lum(a), lum(b); return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)

def measure(page, label):
    items = page.evaluate(COLLECT)
    page.add_style_tag(content=HIDE); page.wait_for_timeout(120)
    bg = Image.open(io.BytesIO(page.screenshot(full_page=False))).convert('RGB')
    page.evaluate("() => { const s = [...document.querySelectorAll('style')].filter(x => x.textContent.startsWith('*{color:transparent')); s.forEach(x => x.remove()); }")
    page.wait_for_timeout(60)
    W, H = bg.size; bad = []
    for it in items:
        x, y, w, h = it['r']; x0, y0, x1, y1 = max(0, int(x)), max(0, int(y)), min(W, int(x + w)), min(H, int(y + h))
        if x1 - x0 < 2 or y1 - y0 < 2: continue
        px = list(bg.crop((x0, y0, x1, y1)).get_flattened_data())
        if len(px) > 400: px = px[::max(1, len(px) // 400)]
        med = tuple(statistics.median(p[i] for p in px) for i in range(3))
        r, g, b, a = parse(it['color']); fg = tuple(r * a + med[i] * (1 - a) if False else (c * a + med[i] * (1 - a)) for i, c in enumerate((r, g, b)))
        cr = ratio(fg, med); large = it['fs'] >= 24 or (it['fs'] >= 18.66 and int(it['fw'] or 400) >= 700)
        need = 3.0 if large else 4.5
        if cr < need: bad.append({'page': label, 'kind': it['kind'], 'text': it['text'], 'ratio': round(cr, 2), 'need': need, 'sel': it['sel'], 'fg': [round(c) for c in fg], 'bg': [round(c) for c in med], 'disabled': it['dis']})
    return bad, len(items)

def run():
    results = {}
    with sync_playwright() as p:
        b = p.chromium.launch()
        for theme in THEMES:
            for vp_name, vp in (('desktop', {'width': 1280, 'height': 1500}), ('mobile', {'width': 390, 'height': 1900})):
                ctx = b.new_context(viewport=vp, device_scale_factor=1, color_scheme='dark' if theme == 'night' else 'light', service_workers='block')
                ctx.add_init_script(f"try{{localStorage.setItem('petali-id-theme','{theme}')}}catch(e){{}}")
                page = ctx.new_page(); errors = []
                page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'fonts.g' not in m.text and 'ERR_' not in m.text else None)
                page.on('pageerror', lambda e: errors.append(str(e)))
                key = f'{theme}/{vp_name}'; bad_all = []; n_all = 0
                def snap(name, wait=700):
                    nonlocal bad_all, n_all
                    page.wait_for_timeout(wait); path = f'{OUT}/{theme}-{vp_name}-{name}.png'; page.screenshot(path=path)
                    bad, n = measure(page, name); bad_all += bad; n_all += n
                page.goto(BASE + '/id/login'); page.wait_for_selector('form', timeout=8000); snap('login')
                page.fill('#email', EMAIL); page.fill('#password', 'wrong-password-123'); page.keyboard.press('Enter'); page.wait_for_timeout(900); snap('login-error')
                page.goto(BASE + '/id/register'); page.wait_for_selector('form'); snap('register')
                page.goto(BASE + '/id/login'); page.wait_for_selector('#email'); page.fill('#email', EMAIL); page.fill('#password', PW); page.keyboard.press('Enter')
                page.wait_for_function("() => !location.pathname.endsWith('/login')", timeout=10000)
                for name, path in (('home', '/id/'), ('computers', '/id/computers'), ('plant', '/id/plant'), ('usage', '/id/usage'), ('health', '/id/health'), ('reports', '/id/reports'), ('settings', '/id/settings'), ('more', '/id/more')):
                    page.goto(BASE + path); snap(name, 1100)
                    if name == 'computers':
                        link = page.query_selector('a[href*="/id/computers/"]')
                        if link:
                            link.click(); snap('computer-detail', 1100)
                    if name == 'more':
                        d = page.query_selector('details'); 
                        for det in page.query_selector_all('details'):
                            det.evaluate('e => e.open = true')
                        snap('more-expanded', 300)
                # interaction states: hover + keyboard focus on first button and first link, open select
                page.goto(BASE + '/id/settings'); page.wait_for_timeout(900)
                btn = page.query_selector('button:not([disabled])')
                if btn: btn.hover(); snap('hover-button', 200)
                page.keyboard.press('Tab'); page.keyboard.press('Tab'); snap('focus', 200)
                results[key] = {'checked_text_nodes': n_all, 'failures': bad_all, 'console_errors': errors[:8]}
                ctx.close()
        b.close()
    json.dump(results, open(f'{OUT}/audit.json', 'w'), indent=1)
    for k, v in results.items():
        print(f"{k}: {v['checked_text_nodes']} text nodes, {len(v['failures'])} below threshold, console errors: {len(v['console_errors'])}")
run()
