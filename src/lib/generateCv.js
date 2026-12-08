import content from '../data/content.js';

/**
 * Normalise text for jsPDF's standard (WinAnsi) Helvetica font:
 * collapse whitespace and map common smart punctuation to ASCII.
 */
function sanitize(value) {
  if (value == null) return '';
  return String(value)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014\u2015]/g, '-')
    .replace(/\u2022/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function shortenUrl(url) {
  const clean = sanitize(url);
  if (!clean) return '';
  return clean
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/$/, '');
}

export async function generateCv() {
  // Lazy-load jsPDF only on demand (i.e. when the user clicks Download CV),
  // so it stays out of the initial bundle. Never import it at module top level.
  const mod = await import('jspdf');
  const JsPDF = mod.jsPDF || mod.default;
  if (!JsPDF) throw new Error('jsPDF failed to load');

  const doc = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });

  const pageWidth = doc.internal.pageSize.getWidth(); // 210 (A4, mm)
  const marginX = 15;
  const textWidth = pageWidth - marginX * 2;
  let y = 13; // top margin

  const setFont = (style, size) => {
    doc.setFont('helvetica', style);
    doc.setFontSize(size);
  };

  /** Wrapped plain text at the left margin. */
  function drawWrapped(text, { size = 10, style = 'normal', lineHeight = 4.8, gapAfter = 0 } = {}) {
    const clean = sanitize(text);
    if (!clean) return;
    setFont(style, size);
    for (const line of doc.splitTextToSize(clean, textWidth)) {
      doc.text(line, marginX, y);
      y += lineHeight;
    }
    y += gapAfter;
  }

  /**
   * Bold label followed by regular text on the same baseline; the text
   * wraps to the full width on subsequent lines.
   */
  function drawPrefixed(label, text, { size = 10, lineHeight = 4.8, gapAfter = 1 } = {}) {
    const cleanLabel = sanitize(label);
    const cleanText = sanitize(text);
    if (!cleanLabel && !cleanText) return;
    if (!cleanText) {
      setFont('bold', size);
      doc.text(cleanLabel, marginX, y);
      y += lineHeight + gapAfter;
      return;
    }
    if (!cleanLabel) {
      drawWrapped(cleanText, { size, lineHeight, gapAfter });
      return;
    }

    setFont('bold', size);
    const labelWidth = doc.getTextWidth(cleanLabel) + 2;
    setFont('normal', size);

    const lines = [];
    let current = '';
    let maxWidth = textWidth - labelWidth;
    for (const word of cleanText.split(' ')) {
      const trial = current ? `${current} ${word}` : word;
      if (doc.getTextWidth(trial) <= maxWidth || !current) {
        current = trial;
      } else {
        lines.push(current);
        current = word;
        maxWidth = textWidth;
      }
    }
    if (current) lines.push(current);

    lines.forEach((line, i) => {
      if (i === 0) {
        setFont('bold', size);
        doc.text(cleanLabel, marginX, y);
        setFont('normal', size);
        doc.text(line, marginX + labelWidth, y);
      } else {
        setFont('normal', size);
        doc.text(line, marginX, y);
      }
      y += lineHeight;
    });
    y += gapAfter;
  }

  function drawSection(title) {
    const clean = sanitize(title);
    if (!clean) return;
    y += 2.5;
    setFont('bold', 10.5);
    doc.text(clean.toUpperCase(), marginX, y);
    y += 2;
    doc.setDrawColor(170, 170, 170);
    doc.setLineWidth(0.25);
    doc.line(marginX, y, marginX + textWidth, y);
    doc.setDrawColor(0, 0, 0);
    y += 4.5;
  }

  // ---------- Header ----------
  const name = sanitize(content.name || content.displayName) || 'CV';
  setFont('bold', 19);
  doc.text(name, marginX, y);
  y += 8;

  const roleLine = sanitize(content.cv?.roleLine) || 'Web Developer | WordPress & WooCommerce | Web Analytics';
  setFont('bold', 10.5);
  doc.text(roleLine, marginX, y);
  y += 5.5;

  const links = content.links || {};
  const linkPart = (label, url) => {
    const short = shortenUrl(url);
    return short ? `${label}: ${short}` : '';
  };

  setFont('normal', 9);
  const contactParts = [sanitize(content.location), sanitize(content.email)].filter(Boolean);
  if (contactParts.length) {
    drawWrapped(contactParts.join('  |  '), { size: 9, lineHeight: 4.2 });
  }
  const linkLine1 = [linkPart('LinkedIn', links.linkedin), linkPart('GitHub', links.github)].filter(Boolean).join('  |  ');
  const linkLine2 = [linkPart('Upwork', links.upwork), linkPart('Fiverr', links.fiverr)].filter(Boolean).join('  |  ');
  if (linkLine1) drawWrapped(linkLine1, { size: 9, lineHeight: 4.2 });
  if (linkLine2) drawWrapped(linkLine2, { size: 9, lineHeight: 4.2 });

  y += 1.5;
  doc.setLineWidth(0.5);
  doc.line(marginX, y, marginX + textWidth, y);
  y += 3;

  // ---------- Summary ----------
  drawSection('Summary');
  drawWrapped(content.home?.intro, { size: 10, lineHeight: 4.9 });

  // ---------- Experience ----------
  const experience = Array.isArray(content.about?.experience) ? content.about.experience : [];
  if (experience.length) {
    drawSection('Experience');
    for (const job of experience) {
      const role = sanitize(job?.role);
      const org = sanitize(job?.org);
      const period = sanitize(job?.period);
      const heading = [role, org].filter(Boolean).join(' - ') + (period ? ` (${period})` : '');
      if (heading) drawWrapped(heading, { size: 10.5, style: 'bold', lineHeight: 5 });
      if (sanitize(job?.description)) {
        drawWrapped(job.description, { size: 10, lineHeight: 4.8, gapAfter: 2 });
      } else {
        y += 2;
      }
    }
  }

  // ---------- Projects ----------
  const projects = Array.isArray(content.projects) ? content.projects : [];
  if (projects.length) {
    drawSection('Projects');
    for (const project of projects) {
      const projectName = sanitize(project?.name);
      if (!projectName) continue;
      const description = sanitize(project?.description);
      const tech = Array.isArray(project?.tech) ? project.tech.map(sanitize).filter(Boolean) : [];
      const rest = [description, tech.length ? `(${tech.join(', ')})` : ''].filter(Boolean).join(' ');
      drawPrefixed(`${projectName}:`, rest, { size: 10, lineHeight: 4.8, gapAfter: 1.6 });
    }
  }

  // ---------- Skills ----------
  const skills = Array.isArray(content.skills) ? content.skills : [];
  if (skills.length) {
    drawSection('Skills');
    for (const group of skills) {
      const label = sanitize(group?.group);
      const items = Array.isArray(group?.items) ? group.items.map(sanitize).filter(Boolean) : [];
      if (!label && !items.length) continue;
      drawPrefixed(label ? `${label}:` : '', items.join(', '), { size: 10, lineHeight: 4.8, gapAfter: 0.8 });
    }
  }

  // ---------- Education ----------
  const education = Array.isArray(content.about?.education) ? content.about.education : [];
  if (education.length) {
    drawSection('Education');
    for (const entry of education) {
      const title = sanitize(entry?.title);
      const place = sanitize(entry?.place);
      const period = sanitize(entry?.period);
      const rest = [place, period ? `(${period})` : ''].filter(Boolean).join(' ');
      if (title || rest) drawPrefixed(title ? `${title}:` : '', rest, { size: 10, lineHeight: 4.8, gapAfter: 0.8 });
      if (sanitize(entry?.note)) {
        drawWrapped(entry.note, { size: 9, style: 'italic', lineHeight: 4.2, gapAfter: 0.8 });
      }
    }
  }

  // ---------- Languages ----------
  const languages = Array.isArray(content.about?.languages)
    ? content.about.languages.map(sanitize).filter(Boolean)
    : [];
  const typing = sanitize(content.about?.typing);
  if (languages.length || typing) {
    drawSection('Languages');
    if (languages.length) drawWrapped(languages.join(', '), { size: 10, lineHeight: 4.8, gapAfter: 0.8 });
    if (typing) drawPrefixed('Typing:', typing, { size: 10, lineHeight: 4.8, gapAfter: 0 });
  }

  const filename = sanitize(content.cv?.filename) || 'Md_Imran_Ali_CV.pdf';
  doc.save(filename);
}
