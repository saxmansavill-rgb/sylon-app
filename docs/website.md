# Website

`website/` is the source of https://sylonsystems.neocities.org. It is plain HTML, CSS and JavaScript with no
build step. It is uploaded to Neocities by hand; nothing in this repository deploys it.

Preview it with `python3 -m http.server 4390 --directory website`.

The page links to `releases/latest/download/Sylon-Systems-mac.dmg` and `Sylon-Systems-Windows-x64-Setup.exe`, and
describes the **Just me** and **My agency** choices. Upload it only after a release with those installers is public.
Otherwise the Mac link fails and the setup text is wrong.

## Files and pictures

`index.html`, `guide.html` (getting started), `privacy.html`, `style.css`, `script.js`, `robots.txt`, `sitemap.xml`,
`fonts/` (Geist, with its licence) and `images/`. Upload changed files to the same paths.

The pictures of the app (`images/app/`, `images/guide/`) and the link preview (`images/share.jpg`) are made with
fictional records, in headless Chrome with a throwaway profile:

```sh
npm ci
node scripts/website-shots.mjs
```

Add `--app <folder>` to picture another checkout of the app, and `--only overview,guide,share` for some of them. The
script prints where the app put each sidebar entry; the buttons over the first picture (`.hot` in `index.html`) use
those figures. After changing `style.css` or `script.js`, raise the `?v=` number in every page that loads it.
