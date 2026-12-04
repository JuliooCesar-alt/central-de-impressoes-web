import { monochrome } from "./zpl.mjs?v=11";

function raster(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  return { canvas, context };
}

function result(context, width, height, options) {
  const { rotation = 0, mirror, negative, dither } = options;
  let output = context;
  if (rotation || mirror) {
    const sideways = rotation % 180 !== 0;
    const rotated = raster(sideways ? height : width, sideways ? width : height);
    output = rotated.context;
    output.translate(rotated.canvas.width / 2, rotated.canvas.height / 2);
    if (mirror) output.scale(-1, 1);
    output.rotate(rotation * Math.PI / 180);
    output.drawImage(context.canvas, -width / 2, -height / 2);
  }
  const image = output.getImageData(0, 0, output.canvas.width, output.canvas.height);
  const bitmap = monochrome(image, dither, negative);
  return { image, bitmap };
}

export async function renderPage(pdf, number, width, height, options) {
  const page = await pdf.getPage(number);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(width / base.width, height / base.height) });
  const { canvas, context } = raster(width, height);
  await page.render({
    canvas, canvasContext: context, viewport, background: "#ffffff",
    transform: [1, 0, 0, 1, (width - viewport.width) / 2, (height - viewport.height) / 2],
  }).promise;
  return result(context, width, height, options);
}

export function renderImage(bitmap, width, height, options) {
  const { context } = raster(width, height);
  const { x, y, scale: zoom } = options;
  const scale = Math.min(width / bitmap.width, height / bitmap.height) * zoom;
  const paintedWidth = Math.max(1, Math.round(bitmap.width * scale));
  const paintedHeight = Math.max(1, Math.round(bitmap.height * scale));
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, Math.floor((width - paintedWidth) / 2) + x,
    Math.floor((height - paintedHeight) / 2) + y, paintedWidth, paintedHeight);
  return result(context, width, height, options);
}

function wrapText(context, text, width) {
  const lines = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.trim().split(/[^\S\n]+/)) {
      const joined = line ? `${line} ${word}` : word;
      if (context.measureText(joined).width <= width) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (const character of word) {
        if (line && context.measureText(line + character).width > width) {
          lines.push(line);
          line = "";
        }
        line += character;
      }
    }
    lines.push(line);
  }
  return lines;
}

const textFonts = new Map([
  ["system", "system-ui, sans-serif"],
  ["sans", "Arial, sans-serif"],
  ["arial-black", '"Arial Black", Arial, sans-serif'],
  ["arial-narrow", '"Arial Narrow", Arial, sans-serif'],
  ["avenir", '"Avenir Next", Arial, sans-serif'],
  ["futura", "Futura, sans-serif"],
  ["optima", "Optima, sans-serif"],
  ["trebuchet", '"Trebuchet MS", sans-serif'],
  ["verdana", "Verdana, sans-serif"],
  ["baskerville", "Baskerville, serif"],
  ["didot", "Didot, serif"],
  ["serif", "Georgia, serif"],
  ["palatino", "Palatino, serif"],
  ["times", '"Times New Roman", serif'],
  ["mono", '"Courier New", monospace'],
  ["menlo", "Menlo, monospace"],
]);

export function renderText(text, width, height, options) {
  const { context } = raster(width, height);
  const padding = 12;
  const availableWidth = width - 2 * padding;
  const availableHeight = height - 2 * padding;
  context.fillStyle = "#000";
  const { size: selectedSize, horizontal, vertical } = options;
  const font = textFonts.get(options.font) ?? textFonts.get("system");
  const maximum = selectedSize ?? Math.min(72, Math.floor(availableHeight / 1.25));
  const minimum = selectedSize ?? 12;

  for (let size = maximum; size >= minimum; size--) {
    context.font = `600 ${size}px ${font}`;
    const lines = wrapText(context, text.trim(), availableWidth);
    const lineHeight = Math.ceil(size * 1.25);
    const metrics = lines.map(line => context.measureText(line));
    const top = Math.min(...metrics.map((line, index) => index * lineHeight - line.actualBoundingBoxAscent));
    const bottom = Math.max(...metrics.map((line, index) => index * lineHeight + line.actualBoundingBoxDescent));
    const freeHeight = availableHeight - (bottom - top);
    if (freeHeight < 0 || metrics.some(line => line.actualBoundingBoxLeft + line.actualBoundingBoxRight > availableWidth)) continue;

    const verticalOffset = vertical === "middle" ? freeHeight / 2 : vertical === "bottom" ? freeHeight : 0;
    for (const [index, line] of lines.entries()) {
      const { actualBoundingBoxLeft: left, actualBoundingBoxRight: right } = metrics[index];
      const freeWidth = availableWidth - left - right;
      const horizontalOffset = horizontal === "center" ? freeWidth / 2 : horizontal === "right" ? freeWidth : 0;
      context.fillText(line, Math.round(padding + left + horizontalOffset),
        Math.round(padding - top + verticalOffset + index * lineHeight));
    }
    return result(context, width, height, { ...options, dither: "threshold" });
  }
  throw new Error("O texto não cabe na etiqueta. Reduza o tamanho ou o conteúdo, ou aumente a etiqueta.");
}

export function composeRow(roll, labels) {
  const { width, height, left, pitch } = roll;
  const { context } = raster(width, height);
  labels.forEach(({ image }, column) => context.putImageData(image, left + pitch * column, 0));
  return result(context, width, height, {});
}
