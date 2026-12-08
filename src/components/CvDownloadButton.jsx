import { useState } from 'react';

export default function CvDownloadButton({ label = 'Download CV', className = '' }) {
  const [busy, setBusy] = useState(false);

  async function handleClick() {
    if (busy) return;
    setBusy(true);
    try {
      // Lazy-load the PDF generator (and, in turn, jsPDF) only on click,
      // keeping both out of the initial bundle / first paint.
      const { generateCv } = await import('../lib/generateCv.js');
      await generateCv();
    } catch (error) {
      console.error('Failed to generate CV:', error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      className={className}
      onClick={handleClick}
      disabled={busy}
      aria-busy={busy}
    >
      {busy ? 'Preparing CV…' : label}
    </button>
  );
}
