const DOTS_PER_MM = 8;
export const PRINT_WIDTH_MM = 104;
const encoder = new TextEncoder();

export function labelDots(mm) {
  return Math.round(mm * DOTS_PER_MM);
}

export function printSettings(settings) {
  const { darkness, speed, method, media } = settings;
  const heat = /^(?:[0-9]|1[0-5])$/.test(darkness) ? `~SD${darkness.padStart(2, "0")}\n` : "";
  const rate = /^[123]$/.test(speed) ? `^PR${speed}` : "";
  const thermal = /^[DT]$/.test(method) ? `^MT${method}` : "";
  const sensor = /^[WMC]$/.test(media) ? `^MN${media}` : "";
  return heat + rate + thermal + sensor;
}

function formatLabel(width, height, body, copies = 1, settings = {}) {
  return encoder.encode(`^XA${printSettings(settings)}^PW${width}^LL${height}^LH0,0${body}^PQ${copies}^XZ\n`);
}

export function rollGeometry(labelWidth, height, columns, gap, left) {
  const pitch = labelWidth + gap;
  const width = left + pitch * (columns - 1) + labelWidth;
  return { labelWidth, height, columns, left, pitch, width };
}

export function* labelRows(first, last, copies, columns) {
  let row = [];
  for (let page = first; page <= last; page++) {
    let remaining = copies;
    while (remaining) {
      if (!row.length && remaining >= columns) {
        const repeats = Math.floor(remaining / columns);
        yield { pages: Array(columns).fill(page), repeats };
        remaining -= repeats * columns;
        continue;
      }
      const count = Math.min(columns - row.length, remaining);
      row.push(...Array(count).fill(page));
      remaining -= count;
      if (row.length === columns) {
        yield { pages: row, repeats: 1 };
        row = [];
      }
    }
  }
  if (row.length) yield { pages: row, repeats: 1 };
}

export function testLabel(roll, settings) {
  const { width, labelWidth, height, left, pitch, columns } = roll;
  const font = Math.min(34, Math.floor((labelWidth - 20) / 10), Math.floor((height - 20) / 2));
  const body = Array.from({ length: columns }, (_, column) => {
    const text = columns > 1 ? `COLUNA ${column + 1}` : "TESTE L42";
    return `^FO${left + pitch * column + 10},10^A0N,${font},${font}^FD${text}^FS`;
  });
  return formatLabel(width, height, body.join(""), 1, settings);
}

const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export function monochrome(image, dither = "threshold", negative = false) {
  const { width, height, data } = image;
  const rowBytes = Math.ceil(width / 8);
  const bytes = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = (y * width + x) * 4;
      const gray = (299 * data[pixel] + 587 * data[pixel + 1] + 114 * data[pixel + 2]) / 1000;
      const onWhite = 255 - (255 - gray) * data[pixel + 3] / 255;
      const threshold = dither === "ordered" ? (bayer[(y % 4) * 4 + x % 4] + .5) * 16 : 128;
      const black = negative ? onWhite >= threshold : onWhite < threshold;
      if (black) bytes[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
      data.fill(black ? 0 : 255, pixel, pixel + 3);
      data[pixel + 3] = 255;
    }
  }
  return { bytes, rowBytes };
}

const hex = Array.from({ length: 256 }, (_, n) => n.toString(16).padStart(2, "0").toUpperCase());

export function graphicLabel(width, height, bitmap, copies, settings) {
  const { bytes, rowBytes } = bitmap;
  const rowsPerField = Math.floor(99999 / rowBytes);
  const fields = [];
  for (let row = 0; row < height; row += rowsPerField) {
    const band = bytes.subarray(row * rowBytes, (row + rowsPerField) * rowBytes);
    const graphic = Array.from(band, byte => hex[byte]).join("");
    fields.push(`^FO0,${row}^GFA,${band.length},${band.length},${rowBytes},${graphic}^FS`);
  }
  return formatLabel(width, height, fields.join(""), copies, settings);
}

export function networkCommand(mode, address, mask, gateway) {
  if (mode === "dhcp") return "^XA^ND2,D^XZ~JR";
  const normalize = value => {
    const parts = value.trim().split(".");
    if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) {
      throw new Error("Informe endereços IPv4 válidos para IP, máscara e gateway.");
    }
    return parts.map(Number).join(".");
  };
  const ip = normalize(address);
  const subnet = normalize(mask);
  const router = normalize(gateway);
  const maskBits = subnet.split(".").map(part => Number(part).toString(2).padStart(8, "0")).join("");
  if (!/^1+0+$/.test(maskBits)) throw new Error("Informe uma máscara IPv4 válida.");
  return `^XA^ND2,P,${ip},${subnet},${router}^XZ~JR`;
}
