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

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
// The `n` bytes of base64 `b64` from byte `at`, decoded alone, so a size is read without decoding the whole image.
function bytes(b64, at, n) {
  const from = Math.floor(at / 3);
  const out = [];
  for (let q = from * 4; q < Math.ceil((at + n) / 3) * 4; q += 4) {
    const v = [0, 1, 2, 3].map((i) => B64.indexOf(b64[q + i]));
    const x = (v[0] << 18) | (v[1] << 12) | (Math.max(v[2], 0) << 6) | Math.max(v[3], 0);
    out.push((x >> 16) & 255, (x >> 8) & 255, x & 255);
  }
  return out.slice(at - from * 3, at - from * 3 + n);
}
const be16 = (b, i) => (b[i] << 8) | b[i + 1];

// An image's size in pixels, { width, height }, read from its PNG or JPEG header in what the hub is sent.
export function imageSize({ type, b64 }) {
  if (type === "png") {
    const b = bytes(b64, 16, 8);
    return { width: be16(b, 0) * 65536 + be16(b, 2), height: be16(b, 4) * 65536 + be16(b, 6) };
  }
  // A JPEG's segments, each its marker and length, up to the frame's (SOF0 to SOF15, but DHT, JPG and DAC).
  for (let at = 2; at + 9 <= (b64.length * 3) / 4;) {
    const [ff, m, ...len] = bytes(b64, at, 4);
    if (ff !== 255) break;
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) {
      const f = bytes(b64, at + 5, 4);
      return { width: be16(f, 2), height: be16(f, 0) };
    }
    at += 2 + be16(len, 0);
  }
  throw new Error("Couldn't read the image's size.");
}
