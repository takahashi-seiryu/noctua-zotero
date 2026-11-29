#!/usr/bin/env python3
"""Build a Zotero XPI using only Python's standard library."""
from pathlib import Path
import json
import re
import zipfile
import argparse

parser = argparse.ArgumentParser()
parser.add_argument("--development", action="store_true", help="Disable automatic updates in this development XPI only")
args = parser.parse_args()

root = Path(__file__).resolve().parent.parent
manifest = json.loads((root / "manifest.json").read_text())
suffix = "-mcp-development" if args.development else ""
target = root / "dist" / f"noctua-notes-{manifest['version']}{suffix}.xpi"
target.parent.mkdir(exist_ok=True)
files = [root / n for n in ["manifest.json", "bootstrap.js", "prefs.js", "LICENSE", "THIRD_PARTY_NOTICES.md"]]
for folder in ["lib", "content", "locale"]:
    files.extend(p for p in (root / folder).rglob("*") if p.is_file() and not p.name.startswith("."))
with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as out:
    for path in sorted(files):
        name = path.relative_to(root)
        if path.name == "manifest.json" and args.development:
            out.writestr(str(name), json.dumps(manifest, indent=2))
        elif path.name == "prefs.js" and args.development:
            out.writestr(str(name), path.read_text().replace(
                'pref("extensions.noctua-notes.mcp.enabled", false);',
                'pref("extensions.noctua-notes.mcp.enabled", true);'))
        elif path.name == "bootstrap.js" and args.development:
            # Keep Zotero's required update URL. Disable updates through the
            # add-on manager for this development installation only.
            code = path.read_text().replace('  await Zotero.initializationPromise;', '''  await Zotero.initializationPromise;
  const {AddonManager:DevelopmentAddonManager}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const developmentAddon=await DevelopmentAddonManager.getAddonByID(id);
  if(developmentAddon)developmentAddon.applyBackgroundUpdates=DevelopmentAddonManager.AUTOUPDATE_DISABLE;''', 1)
            out.writestr(str(name), code)
        elif path.name == "editor.html":
            # Zotero keeps chrome:// stylesheets in memory across in-place plugin updates.
            # A per-version query makes an updated editor load its own CSS and scripts.
            html = re.sub(r'((?:href|src)="(?!vendor/)[\w.-]+\.(?:css|js))"', lambda m: m.group(1) + "?v=" + manifest["version"] + '"', path.read_text())
            out.writestr(str(name), html)
        else:
            out.write(path, name)
print(target)
print(f"{len(files)} files, {target.stat().st_size:,} bytes")
