import { PRINT_WIDTH_MM, graphicLabel, labelDots, labelRows, networkCommand, printSettings, rollGeometry, testLabel } from "./zpl.mjs?v=11";
import { openPrinter, sendLabel } from "./usb.mjs?v=11";

import { composeRow, renderImage, renderPage, renderText } from "./content.mjs?v=11";

const $ = id => document.getElementById(id);
const { usb } = navigator;
const isWindows = /^Win/i.test(navigator.userAgentData?.platform || navigator.platform);
const settingIds = ["darkness", "speed", "method", "media"];
const layoutIds = ["rotation", "mirror", "negative", "image-x", "image-y", "image-scale", "dither"];
const rollIds = ["columns", "column-gap", "roll-left"];
const textDefaults = { "text-font": "system", "text-size": "", "text-horizontal": "left", "text-vertical": "top" };
const textIds = Object.keys(textDefaults);
const profileDefaults = { columns: "1", "column-gap": "4", "roll-left": "0", ...textDefaults };
const profileIds = ["width", "height", "copies", ...rollIds, ...layoutIds, ...textIds, ...settingIds];
const hardwareIds = ["calibrate", "cancel", "nvram", "network"];
const controls = ["mode", "file", "image", "text", "raw", "raw-file", "first", "last",
  "reset-position", "fit-area", "profiles", "profile-name", "profile-save", ...profileIds];
const encoder = new TextEncoder();
let rawFile;
let folder;
let printInProgress = false;
let cancelRequested = false;
for (let value = 0; value <= 15; value++) $("darkness").add(new Option(String(value), String(value)));
let printer;
let pdf;
let imageBitmap;
let busy = false;
let revision = 0;
let installPrompt;
let pdfLibrary;

function report(message, error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", error);
}

function refresh() {
  $("device").textContent = printer ? printer.productName || "Dispositivo USB conectado" : "Desconectada";
  $("connect").textContent = printer ? "Desconectar USB" : "Conectar USB";
  $("connect").disabled = busy || !usb;
  const mode = $("mode").value;
  const rollError = updateRollStatus(mode);
  $("test").disabled = busy || !printer || Boolean(rollError);
  const hasContent = { pdf, image: imageBitmap, text: $("text").value.trim(), raw: rawFile || $("raw").value.trim() }[mode];
  $("image-placement").hidden = mode !== "image";
  $("column-gap-field").hidden = $("columns").value === "1";
  for (const id of ["width", "height", "copies"]) $(id).parentElement.hidden = mode === "raw";
  $("profile-delete").disabled = busy || !$("profiles").value;
  for (const id of hardwareIds) $(id).disabled = !printer || busy;
  $("cancel").disabled = !printer || (busy && !printInProgress) || cancelRequested;
  $("folder-start").disabled = busy || !printer || Boolean(folder) || !window.showDirectoryPicker;
  $("folder-stop").disabled = !folder;
  $("print").disabled = busy || !printer || !hasContent || (mode !== "raw" && Boolean(rollError));
  for (const source of ["pdf", "image", "text", "raw"]) $(`${source}-source`).hidden = source !== mode;
  for (const id of ["first", "last"]) $(`${id}-field`).hidden = mode !== "pdf";
  controls.forEach(id => { $(id).disabled = busy; });
}

async function run(task, printing = false) {
  if (busy) return;
  busy = true;
  printInProgress = printing;
  refresh();
  try {
    await task();
  } catch (error) {
    report(error.message || String(error), true);
  } finally {
    busy = false;
    printInProgress = false;
    cancelRequested = false;
    refresh();
  }
}

function field(id) {
  const element = $(id);
  if (!element.validity.valid) throw new Error(`Confira o campo “${element.labels[0].textContent.trim()}”.`);
  return element.valueAsNumber;
}

const millimeters = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });

function dimensions() {
  const columns = Number($("columns").value);
  const label = field("width");
  const gap = columns === 1 ? 0 : field("column-gap");
  const left = field("roll-left");
  const roll = rollGeometry(labelDots(label), labelDots(field("height")), columns, labelDots(gap), labelDots(left));
  const widthMm = Math.round((columns * label + (columns - 1) * gap + left) * 10) / 10;
  let error = "";
  if (widthMm > PRINT_WIDTH_MM || roll.width > labelDots(PRINT_WIDTH_MM)) {
    const breakdown = columns > 1
      ? `${columns} × ${millimeters.format(label)} mm por etiqueta + ${millimeters.format(gap)} mm de vão entre colunas`
      : `${millimeters.format(label)} mm de etiqueta`;
    const margin = left ? ` + ${millimeters.format(left)} mm de margem esquerda` : "";
    error = `Fileira de ${millimeters.format(widthMm)} mm (${breakdown}${margin}). O limite é ${PRINT_WIDTH_MM} mm. Ajuste a largura em Arquivos ou as colunas, o vão e a margem em Posição.`;
  }
  return { ...roll, widthMm, error };
}

function printableDimensions() {
  const roll = dimensions();
  if (roll.error) throw new Error(roll.error);
  return roll;
}

function updateRollStatus(mode) {
  const summary = $("roll-summary");
  const warning = $("roll-warning");
  summary.hidden = mode === "raw";
  let error = "";
  try {
    const roll = dimensions();
    const columns = roll.columns === 1 ? "1 coluna" : `${roll.columns} colunas`;
    $("roll-summary-text").textContent = `${columns} · fileira de ${millimeters.format(roll.widthMm)} mm`;
    error = roll.error;
  } catch (inputError) {
    $("roll-summary-text").textContent = "Confira as medidas da bobina.";
    error = inputError.message;
  }
  warning.hidden = mode === "raw" || !error;
  warning.textContent = warning.hidden ? "" : error;
  return error;
}

async function renderRow(mode, row, roll, cache = new Map()) {
  const labels = [];
  for (const page of row.pages) {
    if (!cache.has(page)) cache.set(page, await renderContent(mode, page, roll.labelWidth, roll.height));
    labels.push(cache.get(page));
  }
  if (roll.columns === 1 && roll.left === 0) return labels[0];
  return composeRow(roll, labels);
}

function pages() {
  const first = field("first");
  const last = field("last");
  if (first > last || last > pdf.numPages) throw new Error(`Selecione um intervalo válido entre 1 e ${pdf.numPages}.`);
  return { first, last };
}

function settings() {
  return Object.fromEntries(settingIds.map(id => [id, $(id).value]));
}

function renderContent(mode, number, width, height) {
  const options = {
    rotation: Number($("rotation").value),
    mirror: $("mirror").checked,
    negative: $("negative").checked,
    dither: $("dither").value,
  };
  if (options.rotation % 180 !== 0) [width, height] = [height, width];
  if (mode === "pdf") return renderPage(pdf, number, width, height, options);
  if (mode === "text") {
    const size = $("text-size").value === "" && !$("text-size").validity.badInput
      ? undefined : labelDots(field("text-size"));
    return renderText($("text").value, width, height, {
      ...options, size, font: $("text-font").value, horizontal: $("text-horizontal").value, vertical: $("text-vertical").value,
    });
  }
  return renderImage(imageBitmap, width, height, {
    ...options, x: labelDots(field("image-x")), y: labelDots(field("image-y")),
    scale: field("image-scale") / 100,
  });
}

async function preview() {
  const current = ++revision;
  const canvas = $("preview");
  canvas.hidden = true;
  const mode = $("mode").value;
  const emptyMessage = {
    raw: "O ZPL é enviado diretamente à impressora e não tem prévia neste app.",
    pdf: !pdf && "Selecione um PDF para visualizar a etiqueta.",
    image: !imageBitmap && "Selecione uma imagem para visualizar a etiqueta.",
    text: !$("text").value.trim() && "Digite o texto da etiqueta para visualizar.",
  }[mode];
  if (emptyMessage) {
    $("caption").textContent = emptyMessage;
    return;
  }
  try {
    const { first, last } = mode === "pdf" ? pages() : { first: 1, last: 1 };
    const roll = dimensions();
    const { width, height, columns, labelWidth, pitch, left } = roll;
    const row = labelRows(first, last, field("copies"), columns).next().value;
    const { image } = await renderRow(mode, row, roll);
    if (current !== revision) return;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.putImageData(image, 0, 0);
    if (columns > 1 || left > 0) {
      ctx.strokeStyle = "#5b8175";
      ctx.setLineDash([5, 4]);
      for (let col = 0; col < columns; col++) ctx.strokeRect(left + col * pitch + .5, .5, labelWidth - 1, height - 1);
    }
    if (roll.error && width > labelDots(PRINT_WIDTH_MM)) {
      ctx.strokeStyle = "#a64126";
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(labelDots(PRINT_WIDTH_MM) + .5, 0);
      ctx.lineTo(labelDots(PRINT_WIDTH_MM) + .5, height);
      ctx.stroke();
    }
    canvas.hidden = false;
    const size = columns > 1
      ? `${columns} colunas · ${row.pages.length} preenchida(s) na primeira fileira · ${width} × ${height} pontos`
      : `${width} × ${height} pontos`;
    $("caption").textContent = mode === "pdf" ? `Página ${first} de ${pdf.numPages} · ${size}` : size;
  } catch (error) {
    if (current === revision) $("caption").textContent = error.message;
  }
}

$("file").addEventListener("change", () => run(async () => {
  const previous = pdf;
  const file = $("file").files[0];
  pdf = undefined;
  ++revision;
  $("preview").hidden = true;
  $("caption").textContent = file ? "Abrindo PDF…" : "Selecione um PDF para visualizar a etiqueta.";
  await previous?.destroy();
  if (!file) return;
  try {
    pdfLibrary ??= await import("./vendor/build/pdf.min.mjs");
    pdfLibrary.GlobalWorkerOptions.workerSrc = new URL("./vendor/build/pdf.worker.min.mjs", import.meta.url).href;
    const base = new URL("./vendor/", import.meta.url);
    const task = pdfLibrary.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      cMapUrl: new URL("cmaps/", base).href,
      cMapPacked: true,
      standardFontDataUrl: new URL("standard_fonts/", base).href,
      wasmUrl: new URL("wasm/", base).href,
      iccUrl: new URL("iccs/", base).href,
    });
    try {
      pdf = await task.promise;
    } catch (error) {
      await task.destroy();
      throw error;
    }
  } catch (error) {
    $("caption").textContent = "Não foi possível abrir este PDF.";
    throw error;
  }
  $("first").value = 1;
  $("last").value = 1;
  for (const id of ["first", "last"]) $(id).max = pdf.numPages;
  await preview();
  report(`PDF aberto com ${pdf.numPages} página(s). Confira o intervalo antes de imprimir.`);
}));

$("image").addEventListener("change", () => run(async () => {
  imageBitmap?.close();
  imageBitmap = undefined;
  const file = $("image").files[0];
  if (!file) return preview();
  try {
    imageBitmap = await createImageBitmap(file);
  } catch {
    await preview();
    throw new Error("Não foi possível abrir a imagem. Use um PNG, JPG ou WebP válido.");
  }
  await resetImage(true);
  report("Imagem aberta. Confira o enquadramento na prévia.");
}));

$("mode").addEventListener("change", () => {
  refresh();
  void preview();
});

$("text").addEventListener("input", () => {
  refresh();
  void preview();
});

for (const id of ["width", "height", "first", "last", "copies", ...rollIds, ...layoutIds, ...textIds]) {
  $(id).addEventListener($(id).type === "number" ? "input" : "change", () => {
    refresh();
    void preview();
  });
}

$("connect").addEventListener("click", () => run(async () => {
  if (printer) {
    stopFolder();
    const device = printer;
    printer = undefined;
    await device.close();
    report("Impressora desconectada.");
    return;
  }
  let selected;
  try {
    selected = await usb.requestDevice({ filters: [] });
  } catch (error) {
    if (error.name !== "NotFoundError") throw error;
    report("Nenhum dispositivo selecionado. Ligue a Elgin e confira o cabo USB.");
    return;
  }
  try {
    printer = await openPrinter(selected);
  } catch (error) {
    const hint = isWindows
      ? "Verifique se a interface USB da Elgin está disponível para o Chrome ou Edge pelo WinUSB."
      : "Feche o outro utilitário de impressão se estiver aberto.";
    throw new Error(`Não foi possível abrir a conexão USB. ${hint} ${error.message}`);
  }
  report("Conexão USB aberta. Imprima uma etiqueta de teste para validar.");
}));

usb?.addEventListener("disconnect", event => {
  if (event.device !== printer) return;
  stopFolder();
  printer = undefined;
  refresh();
  report("A impressora foi desconectada. Reconecte o cabo USB.", true);
});

$("test").addEventListener("click", () => run(async () => {
  const roll = printableDimensions();
  await sendLabel(printer, testLabel(roll, settings()));
  report("Teste enviado por USB. Confira a etiqueta na impressora.");
}));

$("print").addEventListener("click", () => run(async () => {
  const target = printer;
  const mode = $("mode").value;
  if (mode === "raw") {
    if (!confirm("Enviar este ZPL diretamente à impressora? O arquivo pode conter comandos de configuração.")) return;
    const data = rawFile ? new Uint8Array(await rawFile.arrayBuffer()) : encoder.encode($("raw").value);
    if (!data.length) throw new Error("O arquivo ZPL está vazio.");
    await sendLabel(target, data);
    if (!(await finishCancellation(target))) report("ZPL enviado por USB.");
    return;
  }
  const roll = printableDimensions();
  const { first, last } = mode === "pdf" ? pages() : { first: 1, last: 1 };
  const copies = field("copies");
  const jobSettings = settings();
  let sent = 0;
  const cache = new Map();
  try {
    for (const row of labelRows(first, last, copies, roll.columns)) {
      if (await finishCancellation(target)) return;
      const { bitmap } = await renderRow(mode, row, roll, cache);
      const lastOnRow = row.pages.at(-1);
      for (const page of cache.keys()) {
        if (page < lastOnRow) cache.delete(page);
      }
      if (await finishCancellation(target)) return;
      await sendLabel(target, graphicLabel(roll.width, roll.height, bitmap, row.repeats, jobSettings));
      sent += row.pages.length * row.repeats;
    }
    if (await finishCancellation(target)) return;
  } catch (error) {
    throw new Error(`${sent} etiqueta(s) enviada(s) antes da falha. Confira a saída antes de reenviar. ${error.message}`);
  }
  report(`${sent} etiqueta(s) enviada(s) por USB. Confira a saída.`);
}, true));

async function finishCancellation(target) {
  if (!cancelRequested) return false;
  await sendLabel(target, encoder.encode("~JA"));
  report("Cancelamento enviado à impressora.");
  return true;
}

$("raw-file").addEventListener("change", () => {
  rawFile = $("raw-file").files[0];
  if (rawFile) $("raw").value = "";
  refresh();
});

$("raw").addEventListener("input", () => {
  rawFile = undefined;
  $("raw-file").value = "";
  refresh();
});

function resetImage(fit) {
  $("image-x").value = 0;
  $("image-y").value = 0;
  if (fit) $("image-scale").value = 100;
  return preview();
}

$("reset-position").addEventListener("click", () => resetImage(false));
$("fit-area").addEventListener("click", () => resetImage(true));

const profileKey = "etiquetas-l42-profiles";
function loadProfiles() {
  return new Map(JSON.parse(localStorage.getItem(profileKey) ?? "[]"));
}

function listProfiles(selected = "") {
  $("profiles").replaceChildren(new Option("Selecione um perfil", ""));
  for (const name of loadProfiles().keys()) $("profiles").add(new Option(name, name));
  $("profiles").value = selected;
}

$("profile-save").addEventListener("click", () => run(async () => {
  const name = $("profile-name").value.trim();
  if (!name) throw new Error("Informe um nome para o perfil.");
  printableDimensions();
  for (const id of ["copies", "image-x", "image-y", "image-scale"]) field(id);
  const profiles = loadProfiles();
  if (profiles.has(name) && !confirm(`Atualizar o perfil “${name}”?`)) return;
  profiles.set(name, Object.fromEntries(profileIds.map(id => [id, $(id).type === "checkbox" ? $(id).checked : $(id).value])));
  localStorage.setItem(profileKey, JSON.stringify([...profiles]));
  listProfiles(name);
  report(`Perfil “${name}” salvo neste navegador.`);
}));

$("profiles").addEventListener("change", () => run(async () => {
  const name = $("profiles").value;
  $("profile-name").value = name;
  if (!name) return;
  const profile = { ...profileDefaults, ...loadProfiles().get(name) };
  for (const id of profileIds) {
    if (!(id in profile)) continue;
    if ($(id).type === "checkbox") $(id).checked = profile[id];
    else $(id).value = profile[id];
  }
  refresh();
  await preview();
  report(`Perfil “${name}” aplicado.`);
}));

$("profile-delete").addEventListener("click", () => run(async () => {
  const name = $("profiles").value;
  if (!confirm(`Excluir o perfil “${name}”?`)) return;
  const profiles = loadProfiles();
  profiles.delete(name);
  localStorage.setItem(profileKey, JSON.stringify([...profiles]));
  listProfiles();
  $("profile-name").value = "";
  report("Perfil excluído.");
}));

$("calibrate").addEventListener("click", () => run(async () => {
  if (!confirm("Calibrar com o rolo atual? A impressora pode avançar algumas etiquetas.")) return;
  const { media, method } = settings();
  const setup = printSettings({ media, method });
  await sendLabel(printer, encoder.encode(setup ? `^XA${setup}^XZ~JC` : "~JC"));
  report("Calibração solicitada. Confira o avanço da mídia.");
}));

$("cancel").addEventListener("click", () => {
  if (!confirm("Cancelar os trabalhos pendentes na impressora?")) return;
  if (printInProgress) {
    cancelRequested = true;
    refresh();
    return;
  }
  void run(async () => {
    await sendLabel(printer, encoder.encode("~JA"));
    report("Cancelamento enviado à impressora.");
  });
});

$("nvram").addEventListener("click", () => run(async () => {
  if (!confirm("Gravar os ajustes na memória da impressora para uso após desligar?")) return;
  await sendLabel(printer, encoder.encode(`^XA${printSettings(settings())}^JUS^XZ`));
  report("Comando de gravação enviado à impressora.");
}));

$("network").addEventListener("click", () => {
  $("network-error").hidden = true;
  $("network-dialog").showModal();
});
$("network-close").addEventListener("click", () => $("network-dialog").close());
$("ip-mode").addEventListener("change", () => {
  const isStatic = $("ip-mode").value === "static";
  $("ip-fields").hidden = !isStatic;
  $("ip-fields").disabled = !isStatic;
});
$("network-form").addEventListener("submit", event => {
  event.preventDefault();
  void run(async () => {
    let command;
    try {
      command = networkCommand($("ip-mode").value, $("ip-address").value, $("ip-mask").value, $("ip-gateway").value);
    } catch (error) {
      $("network-error").textContent = error.message;
      $("network-error").hidden = false;
      return;
    }
    $("network-error").hidden = true;
    if (!confirm("Aplicar essa configuração de rede e reiniciar a impressora?")) return;
    $("network-dialog").close();
    stopFolder();
    const target = printer;
    await sendLabel(target, encoder.encode(command));
    printer = undefined;
    await target.close().catch(() => {});
    report("Configuração enviada. Aguarde a reinicialização e conecte o USB novamente.");
  });
});

function stopFolder(message = "Monitoramento parado.") {
  if (!folder) return;
  clearInterval(folder.timer);
  folder = undefined;
  $("folder-status").textContent = message;
  refresh();
}

async function folderFiles(directory) {
  const files = new Map();
  for await (const handle of directory.values()) {
    if (handle.kind !== "file" || !/\.(zpl|prn|txt)$/i.test(handle.name)) continue;
    const file = await handle.getFile();
    if (file.size) files.set(file.name, { file, signature: `${file.lastModified}:${file.size}` });
  }
  return files;
}

async function scanFolder(session) {
  if (busy || !printer || folder !== session) return;
  await run(async () => {
    try {
      const files = await folderFiles(session.directory);
      for (const [name, { signature, file }] of files) {
        if (folder !== session) return;
        if (session.sent.get(name) === signature || session.seen.get(name) !== signature) continue;
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (folder !== session) return;
        await sendLabel(printer, bytes);
        session.sent.set(name, signature);
        report(`Arquivo “${name}” enviado por USB.`);
      }
      for (const name of session.sent.keys()) {
        if (!files.has(name)) session.sent.delete(name);
      }
      session.seen = new Map(Array.from(files, ([name, entry]) => [name, entry.signature]));
    } catch (error) {
      stopFolder("Monitoramento interrompido por erro. Confira a saída antes de reenviar.");
      throw error;
    }
  });
}

$("folder-start").addEventListener("click", () => run(async () => {
  let directory;
  try {
    directory = await window.showDirectoryPicker({ mode: "read" });
  } catch (error) {
    if (error.name === "AbortError") return;
    throw error;
  }
  if (!confirm(`Monitorar “${directory.name}” e enviar automaticamente novos arquivos ZPL, PRN e TXT por USB?`)) return;
  const files = await folderFiles(directory);
  const sent = new Map(Array.from(files, ([name, entry]) => [name, entry.signature]));
  const session = { directory, sent, seen: new Map() };
  folder = session;
  session.timer = setInterval(() => void scanFolder(session), 2500);
  $("folder-status").textContent = `Monitorando “${directory.name}”. Arquivos já presentes foram ignorados.`;
}));

$("folder-stop").addEventListener("click", () => stopFolder());

const menu = document.querySelector(".top-menu");
const tabs = [...menu.querySelectorAll('[role="tab"]')];
const mobile = window.matchMedia("(max-width: 760px)");

function selectTab(selected, focus = false) {
  const showPreview = selected.id === "tab-preview";
  const workspace = document.querySelector(".workspace");
  workspace.classList.toggle("show-preview", showPreview);
  for (const tab of tabs) {
    const active = tab === selected;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    if (tab.id !== "tab-preview") $(tab.getAttribute("aria-controls")).hidden = !active;
  }
  if (focus) selected.focus();
}

$("edit-roll").addEventListener("click", () => selectTab($("tab-layout"), true));

menu.addEventListener("click", event => {
  const tab = event.target.closest('[role="tab"]');
  if (tab) selectTab(tab);
});

menu.addEventListener("keydown", event => {
  const activeTabs = mobile.matches ? tabs : tabs.slice(0, -1);
  const index = activeTabs.indexOf(event.target);
  const moves = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: activeTabs.length - 1 };
  if (index < 0 || !Object.hasOwn(moves, event.key)) return;
  event.preventDefault();
  const next = (moves[event.key] + activeTabs.length) % activeTabs.length;
  selectTab(activeTabs[next], true);
});

mobile.addEventListener("change", event => {
  if (!event.matches && $("tab-preview").getAttribute("aria-selected") === "true") selectTab($("tab-files"));
});

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
  $("install").hidden = false;
});

$("install").addEventListener("click", async () => {
  const prompt = installPrompt;
  installPrompt = undefined;
  $("install").hidden = true;
  await prompt?.prompt();
});

try { listProfiles(); } catch { report("Não foi possível carregar os perfis locais.", true); }
if (!usb) report("Abra o endereço local no Google Chrome ou Microsoft Edge para usar a conexão USB.", true);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(console.error);
refresh();
