function normalizeLine(line) {
  return line
    .normalize('NFKC')
    .replace(/^[\u2022\u25E6\u25AA\u25AB\u25CF\u25CB\u27A2\u2714\u2713\u2013\u2014\u00B7]\s*/g, '- ')
    .replace(/\u2022/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function isLikelyHeading(line) {
  if (!line) return false;
  if (line.length > 60) return false;
  if (/^(summary|education|skills|work experience|experience|projects|certifications|achievements|languages)$/i.test(line)) {
    return true;
  }
  if (line.includes('/')) return false;
  return /^[A-Z][A-Z\s&-]{3,}$/.test(line);
}

export function normalizeCvText(rawText) {
  const lines = String(rawText || '')
    .replace(/\r/g, '\n')
    .replace(/^\s*--\s*\d+\s+of\s+\d+\s*--\s*$/gm, '')
    .split('\n')
    .map(normalizeLine)
    .filter(Boolean);

  const normalized = [];
  let previousWasHeading = false;

  for (const line of lines) {
    const bulletLine = /^[-*]\s+/.test(line) || /^\d+\.\s+/.test(line);
    const headingLine = isLikelyHeading(line);

    if (headingLine) {
      if (normalized.length && normalized[normalized.length - 1] !== '') normalized.push('');
      normalized.push(`## ${line.replace(/^#+\s*/, '')}`);
      normalized.push('');
      previousWasHeading = true;
      continue;
    }

    if (bulletLine) {
      normalized.push(line.replace(/^[-*]\s*/, '- '));
      previousWasHeading = false;
      continue;
    }

    if (!previousWasHeading && normalized.length && normalized[normalized.length - 1] && !normalized[normalized.length - 1].startsWith('- ') && line.length < 80) {
      normalized[normalized.length - 1] = `${normalized[normalized.length - 1]} ${line}`.replace(/\s+/g, ' ').trim();
    } else {
      normalized.push(line);
    }
    previousWasHeading = false;
  }

  return normalized
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function extractTextFromPdfBuffer(buffer) {
  const mod = await import('pdf-parse');
  const PDFParseClass = mod.PDFParse || mod.default?.PDFParse;
  if (typeof PDFParseClass === 'function') {
    const parser = new PDFParseClass({ data: buffer });
    try {
      const result = await parser.getText();
      return normalizeCvText(result?.text || '');
    } finally {
      await parser.destroy?.().catch(() => {});
    }
  }
  if (typeof mod.default === 'function') {
    const parsed = await mod.default(buffer);
    return normalizeCvText(parsed?.text || '');
  }
  throw new Error('PDF parser module could not be initialized.');
}
