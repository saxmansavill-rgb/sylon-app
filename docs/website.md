# Website

`website/` is the source of https://sylonsystems.neocities.org. It is plain HTML, CSS and JavaScript with no
build step. It is uploaded to Neocities by hand; nothing in this repository deploys it.

Preview it with `python3 -m http.server 4390 --directory website`.

The page links to `releases/latest/download/Sylon-Systems-mac.dmg` and `Sylon-Systems-Windows-x64-Setup.exe`, and
describes the **Just me** and **My agency** choices and Sylon-hosted agency records. Upload it only after a release
with those installers is public and the hosted service has `SYLON_HOSTED_TEAMS=1`. Otherwise the Mac link fails and
the setup and privacy text is wrong.
