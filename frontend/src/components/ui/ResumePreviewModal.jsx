import { AlertCircle, Download, ExternalLink, FileText } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import ModalDialog from './ModalDialog';

export default function ResumePreviewModal() {
  const preview = useAppStore((state) => state.previewResume);
  const close = useAppStore((state) => state.closeResumePreview);

  const previewSrc = preview?.pdfUrl || preview?.htmlUrl || null;
  const openTabUrl = preview?.pdfUrl || preview?.htmlUrl || null;
  const atsReport = preview?.atsReport || null;

  return (
    <ModalDialog
      open={Boolean(preview)}
      onClose={close}
      wide
      title={preview?.title || 'Tailored Resume Preview'}
      subtitle="Clean ATS-ready layout generated from your verified experience"
      icon={
        <div
          style={{
            width: 38,
            height: 38,
            borderRadius: 10,
            background: 'var(--success-bg)',
            color: 'var(--success)',
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0
          }}
        >
          <FileText size={18} />
        </div>
      }
      footer={
        <>
          {openTabUrl ? (
            <a href={openTabUrl} target="_blank" rel="noreferrer" className="btn btn-secondary">
              <ExternalLink size={15} />
              <span>Open in New Tab</span>
            </a>
          ) : null}
          {preview?.pdfUrl ? (
            <a href={preview.pdfUrl} download className="btn btn-primary">
              <Download size={15} />
              <span>Download PDF</span>
            </a>
          ) : null}
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {preview && !preview.pdfUrl && (
          <div
            role="status"
            style={{
              padding: '10px 14px',
              borderRadius: 10,
              background: 'var(--warning-bg)',
              border: '1px solid var(--warning-border)',
              color: 'var(--warning)',
              fontSize: '0.84rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: 8
            }}
          >
            <AlertCircle size={16} style={{ flexShrink: 0 }} />
            <span>PDF export failed or is unavailable — showing HTML resume preview instead.</span>
          </div>
        )}

        {previewSrc ? (
          <div
            style={{
              borderRadius: 12,
              overflow: 'hidden',
              border: '1px solid var(--border)',
              background: '#ffffff',
              blockSize: 'min(64dvh, 640px)'
            }}
          >
            <iframe
              src={previewSrc}
              title={preview?.title || 'Tailored Resume Preview'}
              style={{ width: '100%', height: '100%', border: 'none', display: 'block' }}
            />
          </div>
        ) : (
          <p style={{ margin: 0, color: 'var(--text-soft)' }}>Resume preview is unavailable.</p>
        )}

        {atsReport && (
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 10,
              background: 'var(--surface-2)',
              border: '1px solid var(--border)',
              fontSize: '0.82rem',
              display: 'flex',
              flexDirection: 'column',
              gap: 6
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong>ATS Report</strong>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {atsReport.atsScore != null && (
                  <span className={`pill ${atsReport.atsScore >= 80 ? 'pill-success' : 'pill-warning'}`} style={{ cursor: 'default' }}>
                    {atsReport.atsScore}% ATS
                  </span>
                )}
                {atsReport.pageCount != null && (
                  <span className="pill" style={{ cursor: 'default' }}>
                    {atsReport.pageCount} {atsReport.pageCount === 1 ? 'page' : 'pages'}
                  </span>
                )}
              </div>
            </div>
            {Array.isArray(atsReport.missingKeywords) && atsReport.missingKeywords.length > 0 && (
              <div style={{ color: 'var(--warning)' }}>
                <strong>Missing keywords:</strong> {atsReport.missingKeywords.join(', ')}
              </div>
            )}
            {Array.isArray(atsReport.recommendations) && atsReport.recommendations.length > 0 && (
              <ul style={{ margin: 0, paddingInlineStart: 18, color: 'var(--text-soft)' }}>
                {atsReport.recommendations.map((rec, idx) => (
                  <li key={idx}>{rec}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
