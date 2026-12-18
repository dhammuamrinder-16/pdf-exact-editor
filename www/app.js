pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cloudflare.com';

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

document.getElementById('file-upload').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const arrayBuffer = await file.arrayBuffer();
  pdfBytes = new Uint8Array(arrayBuffer);

  pdfJsDoc = await pdfjsLib.getDocument({ data: pdfBytes.slice() }).promise;
  // Preserve 100% of original PDF metadata (Author, Title, CreationDate, Producer, XMP)
  pdfLibDoc = await PDFLib.PDFDocument.load(pdfBytes, { updateMetadata: false });
  pdfLibDoc.registerFontkit(fontkit);

  totalPages = pdfJsDoc.numPages;
  currentPage = 1;
  document.getElementById('save-btn').disabled = false;
  renderPage(currentPage);
});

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
