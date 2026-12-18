// Disable external worker URL issues inside WKWebView by running PDF.js cleanly
if (typeof pdfjsLib !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cloudflare.com';
}

let pdfBytes = null;
let pdfJsDoc = null;
let pdfLibDoc = null;
let currentPage = 1;
let totalPages = 0;
let scale = 1.5;
let selectMode = false;
let isDrawing = false;
let startX = 0, startY = 0;
let activeSelection = null;
let loadedFileName = 'edited-document.pdf';

const canvas = document.getElementById('pdf-canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const wrapper = document.getElementById('canvas-wrapper');
const selBox = document.getElementById('selection-box');

function toggleSelectMode() {
  selectMode = !selectMode;
  const btn = document.getElementById('mode-toggle');
  const container = document.getElementById('viewer-container');
  btn.textContent = selectMode ? 'Mode: Select Area' : 'Mode: Scroll';
  btn.style.background = selectMode ? '#0a84ff' : '#2c2c2e';
  container.style.touchAction = selectMode ? 'none' : 'pan-x pan-y';
}

function base64ToUint8Array(base64) {
  const raw = atob(base64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    arr[i] = raw.charCodeAt(i);
  }
  return arr;
}

function uint8ArrayToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

// Native iOS Document Picker (bypasses WKWebView sandbox)
async function openNativePDF() {
  try {
    if (typeof pdfjsLib === 'undefined' || typeof PDFLib === 'undefined') {
      alert('PDF libraries did not load. Please check your iPhone internet connection and restart the app.');
      return;
    }

    const FilePicker = window.Capacitor?.Plugins?.FilePicker;
    if (!FilePicker) {
      alert('Native FilePicker plugin not ready.');
      return;
    }

    const result = await FilePicker.pickFiles({
      types: ['application/pdf'],
      limit: 1,
      readData: true
    });

    if (!result || !result.files || result.files.length === 0) return;

    const picked = result.files[0];
    if (!picked.data) {
      alert('Could not read file data from iOS Files.');
      return;
    }

    loadedFileName = (picked.name || 'document.pdf').replace(/\.pdf$/i, '') + '-edited.pdf';
    pdfBytes = base64ToUint8Array(picked.data);

    pdfJsDoc = await pdfjsLib.getDocument({ data: pdfBytes.slice(), disableWorker: true }).promise;
    pdfLibDoc = await PDFLib.PDFDocument.load(pdfBytes, { updateMetadata: false });
    if (typeof fontkit !== 'undefined') {
      pdfLibDoc.registerFontkit(fontkit);
    }

    totalPages = pdfJsDoc.numPages;
    currentPage = 1;
    document.getElementById('save-btn').disabled = false;
    await renderPage(currentPage);
  } catch (err) {
    if (!String(err.message || err).toLowerCase().includes('cancel')) {
      alert('Open PDF Error: ' + (err.message || err));
    }
  }
}

async function renderPage(num) {
  const page = await pdfJsDoc.getPage(num);
  const viewport = page.getViewport({ scale });
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  wrapper.style.width = viewport.width + 'px';
  wrapper.style.height = viewport.height + 'px';

  await page.render({ canvasContext: ctx, viewport }).promise;
  document.getElementById('page-indicator').textContent = `Page ${num} / ${totalPages}`;
  document.getElementById('prev-page').disabled = num <= 1;
  document.getElementById('next-page').disabled = num >= totalPages;
}

function changePage(delta) {
  if (currentPage + delta >= 1 && currentPage + delta <= totalPages) {
    currentPage += delta;
    renderPage(currentPage);
  }
}

wrapper.addEventListener('pointerdown', (e) => {
  if (!selectMode || !pdfJsDoc) return;
  isDrawing = true;
  const rect = wrapper.getBoundingClientRect();
  startX = e.clientX - rect.left;
  startY = e.clientY - rect.top;
  selBox.style.left = startX + 'px';
  selBox.style.top = startY + 'px';
  selBox.style.width = '0px';
  selBox.style.height = '0px';
  selBox.style.display = 'block';
});

wrapper.addEventListener('pointermove', (e) => {
  if (!isDrawing) return;
  const rect = wrapper.getBoundingClientRect();
  const currX = e.clientX - rect.left;
  const currY = e.clientY - rect.top;
  selBox.style.left = Math.min(startX, currX) + 'px';
  selBox.style.top = Math.min(startY, currY) + 'px';
  selBox.style.width = Math.abs(currX - startX) + 'px';
  selBox.style.height = Math.abs(currY - startY) + 'px';
});

wrapper.addEventListener('pointerup', async () => {
  if (!isDrawing) return;
  isDrawing = false;
  const boxRect = {
    x: parseFloat(selBox.style.left),
    y: parseFloat(selBox.style.top),
    w: parseFloat(selBox.style.width),
    h: parseFloat(selBox.style.height)
  };
  if (boxRect.w > 8 && boxRect.h > 8) {
    await analyzeSelection(boxRect);
  } else {
    selBox.style.display = 'none';
  }
});


async function analyzeSelection(box) {
  const page = await pdfJsDoc.getPage(currentPage);
  const viewport = page.getViewport({ scale });
  const textContent = await page.getTextContent();

  let matchedItems = [];
  textContent.items.forEach(item => {
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const itemX = tx[4];
    const itemY = tx[5] - (item.height * scale);
    const itemW = item.width * scale;
    const itemH = item.height * scale;

    if (itemX < box.x + box.w && itemX + itemW > box.x &&
        itemY < box.y + box.h && itemY + itemH > box.y) {
      matchedItems.push({ item, tx, itemX, itemY, itemW, itemH });
    }
  });

  if (matchedItems.length === 0) {
    alert('No editable digital text found inside your selection box.');
    selBox.style.display = 'none';
    return;
  }

  matchedItems.sort((a, b) => a.itemX - b.itemX);

  const primary = matchedItems[0];
  const rawFontName = primary.item.fontName || '';
  const styleObj = textContent.styles[rawFontName] || {};
  const fontFamily = styleObj.fontFamily || rawFontName;
  const isBold = /bold|black|heavy|700|800|demi/i.test(rawFontName + fontFamily);
  const isItalic = /italic|oblique/i.test(rawFontName + fontFamily);
  const fontSize = Math.round(Math.hypot(primary.item.transform[0], primary.item.transform[1]) * 10) / 10;

  const bgSample = ctx.getImageData(Math.max(0, Math.round(primary.itemX)), Math.max(0, Math.round(primary.itemY - 3)), 1, 1).data;
  const bgColor = { r: bgSample[0] / 255, g: bgSample[1] / 255, b: bgSample[2] / 255 };

  const textBoxData = ctx.getImageData(
    Math.max(0, Math.round(primary.itemX)),
    Math.max(0, Math.round(primary.itemY)),
    Math.max(1, Math.round(primary.itemW)),
    Math.max(1, Math.round(primary.itemH))
  ).data;

  let textColor = { r: 0, g: 0, b: 0 };
  let maxDiff = 0;
  for (let i = 0; i < textBoxData.length; i += 4) {
    const diff = Math.abs(textBoxData[i] - bgSample[0]) +
                 Math.abs(textBoxData[i+1] - bgSample[1]) +
                 Math.abs(textBoxData[i+2] - bgSample[2]);
    if (diff > maxDiff) {
      maxDiff = diff;
      textColor = { r: textBoxData[i] / 255, g: textBoxData[i+1] / 255, b: textBoxData[i+2] / 255 };
    }
  }

  const baselineY = Math.round(primary.tx[5]);
  const checkY = Math.min(canvas.height - 1, baselineY + Math.max(2, Math.round(fontSize * 0.16)));
  const rowData = ctx.getImageData(Math.max(0, Math.round(primary.itemX)), checkY, Math.max(1, Math.round(primary.itemW)), 1).data;
  let linePixels = 0;
  for (let i = 0; i < rowData.length; i += 4) {
    const diff = Math.abs(rowData[i] - bgSample[0]) + Math.abs(rowData[i+1] - bgSample[1]) + Math.abs(rowData[i+2] - bgSample[2]);
    if (diff > 60) linePixels++;
  }
  const hasUnderline = (linePixels / (rowData.length / 4)) > 0.65;

  const pageCenter = viewport.width / 2;
  const last = matchedItems[matchedItems.length - 1];
  const totalSelW = (last.itemX + last.itemW) - primary.itemX;
  const selCenter = primary.itemX + (totalSelW / 2);
  let alignment = 'left';
  if (Math.abs(selCenter - pageCenter) < 25) alignment = 'center';
  else if (primary.itemX + totalSelW > viewport.width * 0.8) alignment = 'right';

  const combinedText = matchedItems.map(m => m.item.str).join(' ');

  activeSelection = {
    matchedItems,
    fontFamily,
    isBold,
    isItalic,
    fontSize,
    hasUnderline,
    alignment,
    bgColor,
    textColor
  };

  document.getElementById('detected-info').innerHTML = `
    <strong>Font:</strong> ${fontFamily} | <strong>Size:</strong> ${fontSize}pt<br>
    <strong>Style:</strong> ${isBold ? 'Bold ' : ''}${isItalic ? 'Italic ' : ''}${hasUnderline ? 'Underlined ' : ''}${(!isBold && !isItalic && !hasUnderline) ? 'Regular' : ''} | <strong>Align:</strong> ${alignment.toUpperCase()}
  `;
  document.getElementById('edit-input').value = combinedText;
  document.getElementById('edit-modal').style.display = 'block';
}

async function applyEdit() {
  if (!activeSelection) return;
  try {
    const newText = document.getElementById('edit-input').value;
    const page = pdfLibDoc.getPages()[currentPage - 1];

    let stdFont = PDFLib.StandardFonts.Helvetica;
    const fam = activeSelection.fontFamily.toLowerCase();
    if (fam.includes('times') || fam.includes('serif') || fam.includes('georgia') || fam.includes('garamond')) {
      if (activeSelection.isBold && activeSelection.isItalic) stdFont = PDFLib.StandardFonts.TimesRomanBoldItalic;
      else if (activeSelection.isBold) stdFont = PDFLib.StandardFonts.TimesRomanBold;
      else if (activeSelection.isItalic) stdFont = PDFLib.StandardFonts.TimesRomanItalic;
      else stdFont = PDFLib.StandardFonts.TimesRoman;
    } else if (fam.includes('courier') || fam.includes('mono') || fam.includes('consolas')) {
      if (activeSelection.isBold && activeSelection.isItalic) stdFont = PDFLib.StandardFonts.CourierBoldOblique;
      else if (activeSelection.isBold) stdFont = PDFLib.StandardFonts.CourierBold;
      else if (activeSelection.isItalic) stdFont = PDFLib.StandardFonts.CourierOblique;
      else stdFont = PDFLib.StandardFonts.Courier;
    } else {
      if (activeSelection.isBold && activeSelection.isItalic) stdFont = PDFLib.StandardFonts.HelveticaBoldOblique;
      else if (activeSelection.isBold) stdFont = PDFLib.StandardFonts.HelveticaBold;
      else if (activeSelection.isItalic) stdFont = PDFLib.StandardFonts.HelveticaOblique;
    }

    const embeddedFont = await pdfLibDoc.embedFont(stdFont);

    const first = activeSelection.matchedItems[0];
    const last = activeSelection.matchedItems[activeSelection.matchedItems.length - 1];
    const origX = first.item.transform[4];
    const origY = first.item.transform[5];
    const origEndX = last.item.transform[4] + last.item.width;
    const origTotalW = origEndX - origX;
    const fontSize = activeSelection.fontSize;

    page.drawRectangle({
      x: origX - 1.5,
      y: origY - (fontSize * 0.32),
      width: origTotalW + 4,
      height: fontSize * 1.4,
      color: PDFLib.rgb(activeSelection.bgColor.r, activeSelection.bgColor.g, activeSelection.bgColor.b)
    });

    const newTextWidth = embeddedFont.widthOfTextAtSize(newText, fontSize);
    let drawX = origX;
    if (activeSelection.alignment === 'center') {
      const origCenter = origX + (origTotalW / 2);
      drawX = origCenter - (newTextWidth / 2);
    } else if (activeSelection.alignment === 'right') {
      drawX = origEndX - newTextWidth;
    }

    page.drawText(newText, {
      x: drawX,
      y: origY,
      size: fontSize,
      font: embeddedFont,
      color: PDFLib.rgb(activeSelection.textColor.r, activeSelection.textColor.g, activeSelection.textColor.b)
    });

    if (activeSelection.hasUnderline) {
      page.drawLine({
        start: { x: drawX, y: origY - (fontSize * 0.13) },
        end: { x: drawX + newTextWidth, y: origY - (fontSize * 0.13) },
        thickness: Math.max(0.75, fontSize * 0.07),
        color: PDFLib.rgb(activeSelection.textColor.r, activeSelection.textColor.g, activeSelection.textColor.b)
      });
    }

    pdfBytes = await pdfLibDoc.save({ updateMetadata: false });
    pdfJsDoc = await pdfjsLib.getDocument({ data: pdfBytes.slice(), disableWorker: true }).promise;
    closeModal();
    await renderPage(currentPage);
  } catch (err) {
    alert('Error applying edit: ' + err.message);
  }
}

function closeModal() {
  document.getElementById('edit-modal').style.display = 'none';
  selBox.style.display = 'none';
  activeSelection = null;
}

// Native iOS Filesystem + Share Sheet Export (Preserves 100% Metadata)
async function downloadEditedPDF() {
  if (!pdfLibDoc) return;
  try {
    const finalBytes = await pdfLibDoc.save({ updateMetadata: false });
    const base64Data = uint8ArrayToBase64(finalBytes);

    const Filesystem = window.Capacitor?.Plugins?.Filesystem;
    const Share = window.Capacitor?.Plugins?.Share;

    if (Filesystem && Share) {
      const saved = await Filesystem.writeFile({
        path: loadedFileName,
        data: base64Data,
        directory: 'CACHE'
      });

      await Share.share({
        title: loadedFileName,
        url: saved.uri,
        dialogTitle: 'Save Edited PDF'
      });
    } else {
      const blob = new Blob([finalBytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = loadedFileName;
      a.click();
      URL.revokeObjectURL(url);
    }
  } catch (err) {
    if (!String(err.message || err).toLowerCase().includes('cancel')) {
      alert('Save error: ' + (err.message || err));
    }
  }
}
