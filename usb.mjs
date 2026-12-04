export async function openPrinter(device) {
  try {
    await device.open();
    if (!device.configuration) await device.selectConfiguration(1);
    const port = device.configuration.interfaces.find(item => item.interfaceNumber === 0);
    const endpoint = port?.alternate.endpoints.find(item =>
      item.endpointNumber === 1 && item.direction === "out" && item.type === "bulk");
    if (!endpoint) throw new Error("Interface USB da L42 não encontrada. Confira o dispositivo selecionado.");
    await device.claimInterface(0);
    return device;
  } catch (error) {
    if (device.opened) await device.close().catch(() => {});
    throw error;
  }
}

export async function sendLabel(device, bytes) {
  const chunkSize = 16384;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    const result = await device.transferOut(1, chunk);
    if (result.status !== "ok" || result.bytesWritten !== chunk.length) {
      throw new Error("Transferência USB incompleta. Confira a etiqueta antes de reenviar.");
    }
  }
}
