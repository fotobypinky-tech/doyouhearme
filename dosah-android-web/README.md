# Dosah vysílačky

## Sestavení (stačí prohlížeč)
1. Na github.com založ nový **veřejný** repozitář.
2. V repozitáři: Settings → Pages → Source: **GitHub Actions**.
3. Add file → Upload files: přetáhni složky `web`, `android`, `.github` a `README.md`, potom Commit.
   `.github` je skrytá složka: zobraz ji na Macu Cmd+Shift+tečka, v Linuxu Ctrl+H.
4. Záložka Actions → počkej na zelenou fajfku.

Výsledek:
- web: `https://UZIVATEL.github.io/REPOZITAR/`
- APK: `https://UZIVATEL.github.io/REPOZITAR/dosah.apk`

Na telefonu otevři odkaz na APK a povol instalaci z prohlížeče.
Před instalací novější verze tu starou odinstaluj (ladicí podpis se při každém sestavení mění).

## Web na vlastním počítači (Mac/Linux)
    cd web
    python3 -m http.server 8000 --bind 127.0.0.1
Pak otevři http://localhost:8000
