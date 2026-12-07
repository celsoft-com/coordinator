// The image on the clipboard of the user's own computer, which Herdr gives a mod no way to read (its own feedback
// form alone has it): written by the platform's own tools into the app's folder, where `image()` draws it, with its
// base64 beside it, so the mod never encodes it itself. The one place this is done.

import { appHome } from "herdr";
import * as fs from "fs/promises";
import { sh } from "./machine.js";

// Writes the clipboard's image to $1 (its type's extension added): a screenshot fit into 1600 pixels, a JPEG once it's
// over 2.5 MB; then $1.<ext>.b64. Prints its type and file, or "none" when the clipboard holds no image.
// Images left from popups closed without sending, over an hour old, go.
export const SCRIPT = `f="$1"; mkdir -p "$(dirname "$f")"; find "$(dirname "$f")" -name 'clip-*' -mmin +60 -delete 2>/dev/null
if [ "$(uname)" = Darwin ]; then
  got=$(osascript - "$f.png" <<'EOF'
on run argv
  try
    set d to the clipboard as «class PNGf»
  on error
    return "none"
  end try
  set h to open for access (POSIX file (item 1 of argv)) with write permission
  set eof h to 0
  write d to h
  close access h
  return "ok"
end run
EOF
)
  [ "$got" = ok ] || { echo none; exit 0; }
  w=$(sips -g pixelWidth "$f.png" | awk '/pixelWidth/ { print $2 }'); h=$(sips -g pixelHeight "$f.png" | awk '/pixelHeight/ { print $2 }')
  [ "\${w:-0}" -gt 1600 ] || [ "\${h:-0}" -gt 1600 ] && sips -Z 1600 "$f.png" >/dev/null
  if [ "$(wc -c < "$f.png")" -gt 2500000 ]; then
    sips -s format jpeg -s formatOptions 80 "$f.png" --out "$f.jpg" >/dev/null && rm -f "$f.png" && out="$f.jpg" && type=jpeg
  fi
  out="\${out:-$f.png}"; type="\${type:-png}"
elif command -v wl-paste >/dev/null 2>&1; then
  wl-paste --type image/png > "$f.png" 2>/dev/null || { rm -f "$f.png"; echo none; exit 0; }
  out="$f.png"; type=png
elif command -v xclip >/dev/null 2>&1; then
  xclip -selection clipboard -t image/png -o > "$f.png" 2>/dev/null || { rm -f "$f.png"; echo none; exit 0; }
  out="$f.png"; type=png
else
  echo "Reading the clipboard's image needs wl-paste or xclip here." >&2; exit 3
fi
[ -s "$out" ] || { rm -f "$out"; echo none; exit 0; }
base64 < "$out" | tr -d '\\n' > "$out.b64"
echo "$type $out"`;

const FOLDER = "coordinator/feedback";
let taken = 0;

// The clipboard's image now: { type, path (the app folder's, for image()), file }, or null when it holds none.
export async function clipboardImage() {
  const r = await sh(null, SCRIPT, [`${appHome()}/${FOLDER}/clip-${Date.now()}-${taken++}`]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't read the clipboard.");
  const [type, file] = r.stdout.trim().split(" ");
  if (type === "none" || !file) return null;
  return { type, path: file.slice(appHome().length + 1), file };
}

// What the hub is sent: { type, b64 }.
export const imageData = async (img) => ({ type: img.type, b64: await fs.readFile(`${img.file}.b64`, "utf8") });

// An image no longer wanted, taken out of the app's folder.
export function forget(img) {
  if (!img) return;
  for (const f of [img.file, `${img.file}.b64`]) fs.unlink(f).catch(() => null);
}
