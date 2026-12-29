p='public/index.html'
s=open(p).read()
old_fonts = '''@font-face { font-family: "Fraunces"; src: local("Fraunces"); font-weight: 100 900; }
@font-face { font-family: "Inter"; src: local("Inter"); font-weight: 100 900; }'''
new_fonts = '''@font-face { font-family: "Fraunces"; src: url("/fonts/fraunces.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }
@font-face { font-family: "Fraunces"; src: url("/fonts/fraunces-italic.woff2") format("woff2"); font-weight: 100 900; font-style: italic; font-display: swap; }
@font-face { font-family: "Inter"; src: url("/fonts/inter.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }
@font-face { font-family: "Geist Mono"; src: url("/fonts/geistmono.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }
@font-face { font-family: "Comic Neue"; src: url("/fonts/comicneue-bold.woff2") format("woff2"); font-weight: 700; font-display: swap; }'''
assert old_fonts in s
s=s.replace(old_fonts, new_fonts)
s=s.replace('font-family: "Comic Sans MS", "Comic Sans", "Chalkboard SE", cursive;', 'font-family: "Comic Neue", "Comic Sans MS", cursive;')
# start-with line
s=s.replace('<h1 id="headline">Let’s see what started <em>waiting on you</em>.</h1>', '<h1 id="headline">Let’s see what started <em>waiting on you</em>.</h1>\n      <p class="startwith" id="startWith"></p>')
s=s.replace('.hero-actions {', '.startwith { margin: 18px 0 0; font-family: var(--serif); font-style: italic; font-size: clamp(18px, 2vw, 24px); color: #d9d1c2; max-width: 40ch; }\n.startwith b { font-style: normal; font-weight: 500; color: #f1c27d; }\n.hero-actions {', 1)
s=s.replace('body.sweater .btn.primary {', 'body.sweater .startwith, body.sweater .startwith b { color: #fff200; font-family: "Comic Neue", cursive; }\nbody.sweater .btn.primary {')
# mobile header
s=s.replace('@media (max-width: 860px) {', '''@media (max-width: 560px) {
  .top { flex-direction: column; align-items: flex-start; gap: 12px; }
  .top-actions { justify-content: flex-start; }
  .brand span { max-width: 26ch; }
}
@media (max-width: 860px) {''', 1)
# render startWith
s=s.replace('$("headline").textContent = s.headline;', '''$("headline").textContent = s.headline;
  const sw = $("startWith");
  if (s.startWith) { sw.innerHTML = 'Start with <b>' + esc(s.startWith.title) + '</b> <span style="opacity:.7">· ' + esc(s.startWith.repo) + '</span>'; } else { sw.textContent = ''; }''')
# proof formatting
old = '''const lines = r.proof.map(p => !p.connected ? `${p.provider}: not connected` : p.ok ? `${p.provider}: HTTP 200 in ${p.ms} ms · ${JSON.stringify(p.shows)}` : `${p.provider}: ${p.error}`);'''
new = '''const lines = r.proof.map(p => {
      if (!p.connected) return p.provider + ': not connected';
      if (!p.ok) return p.provider + ': ' + p.error;
      const sh = p.shows || {};
      const detail = p.provider === 'github' ? 'signed in as ' + sh.login : 'root folder “' + sh.folder + '” with ' + sh.items + ' items';
      return p.provider + ' answered through the connector in ' + p.ms + ' ms, ' + detail;
    });'''
assert old in s, 'proof block'
s=s.replace(old, new)
open(p,'w').write(s)
print('ui patched')