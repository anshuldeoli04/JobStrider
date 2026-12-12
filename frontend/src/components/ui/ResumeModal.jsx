import { useEffect, useId, useRef, useState } from 'react';
import { FileText, Upload, CheckCircle2, AlertCircle, Loader2, Sparkles } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import ModalDialog from './ModalDialog';

const STARTER_RESUME_GUIDE = `# [[Your Full Name]]
Email: [[you@example.com]] | Phone: [[+91 98765 43210]] | City: [[Your City, India]]
LinkedIn: linkedin.com/in/[[your-handle]] | GitHub: github.com/[[your-handle]]

## Summary
[[2-3 sentences about your background, core technologies, and target roles.]]

## Skills
- Languages: [[JavaScript, Python, SQL]]
- Frameworks: [[React, Node.js, Express]]
- Tools: [[Git, Docker, PostgreSQL]]

## Projects
### [[Project Name]]
- [[Describe what you built, the technologies used, and the measurable result.]]
- [[Describe another key feature, API integration, or performance improvement.]]

## Education
[[Degree & Major]] — [[University Name]] ([[Start Year]] - [[End Year]])
`;

export default function ResumeModal() {
  const isOpen = useAppStore((state) => state.isResumeModalOpen);
  const close = useAppStore((state) => state.closeResumeModal);
  const config = useAppStore((state) => state.config);
  const uploadCvPdf = useAppStore((state) => state.uploadCvPdf);
  const saveConfig = useAppStore((state) => state.saveConfig);
  const pushToast = useAppStore((state) => state.pushToast);

  const [activeTab, setActiveTab] = useState('upload');
  const [cvText, setCvText] = useState('');
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [modalError, setModalError] = useState('');
  const [pdfReviewHint, setPdfReviewHint] = useState('');

  const fileInputRef = useRef(null);
  const uploadTabRef = useRef(null);
  const editTabRef = useRef(null);
  const textareaId = useId();

  useEffect(() => {
    if (isOpen) {
      setCvText(config?.cv_content || '');
      setActiveTab(config?.has_cv ? 'edit' : 'upload');
      setModalError('');
      setPdfReviewHint('');
    }
    // Only initialize when modal opens so PDF upload state updates do not reset activeTab/errors
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const trimmedLength = cvText.trim().length;
  const wordCount = cvText.trim() ? cvText.trim().split(/\s+/).filter(Boolean).length : 0;
  const hasPlaceholders = /\[\[[^\]\n]{2,80}\]\]/.test(cvText);
  const hasResume = Boolean(config?.has_cv);

  const handlePdfUpload = async (file) => {
    setModalError('');
    setPdfReviewHint('');
    if (!file || !file.name.toLowerCase().endsWith('.pdf')) {
      const msg = 'Please choose a valid .pdf resume file.';
      setModalError(msg);
      pushToast({ type: 'error', title: 'PDF file needed', message: msg });
      return;
    }

    setUploading(true);
    try {
      const res = await uploadCvPdf(file);
      if (res?.cv_content) setCvText(res.cv_content);
      if (res?.warning) {
        setModalError(res.warning);
      } else {
        setPdfReviewHint('Review the extracted text below and fix any formatting or column-order issues, then click Save Resume (or close if it looks good).');
      }
      setActiveTab('edit');
    } catch (err) {
      const msg = err?.response?.data?.error || err.message || 'Try pasting your resume text instead.';
      setModalError(msg);
      pushToast({
        type: 'error',
        title: 'Could not read PDF',
        message: msg
      });
    } finally {
      setUploading(false);
    }
  };

  const handleSaveText = async (e) => {
    e.preventDefault();
    setModalError('');
    setPdfReviewHint('');
    if (hasPlaceholders) {
      const msg = 'Please replace all [[...]] template placeholders with your real resume details before saving.';
      setModalError(msg);
      pushToast({
        type: 'warning',
        title: 'Template placeholders remaining',
        message: msg
      });
      return;
    }
    if (trimmedLength < 200) {
      const msg = 'Please include at least 200 characters (skills, projects, or experience) so AI can evaluate jobs accurately.';
      setModalError(msg);
      pushToast({
        type: 'warning',
        title: 'Add a bit more detail',
        message: msg
      });
      return;
    }

    setSaving(true);
    try {
      await saveConfig({ cv_content: cvText });
      close();
    } catch (err) {
      const msg = err?.response?.data?.error || err.message;
      setModalError(msg);
      pushToast({
        type: 'error',
        title: 'Save failed',
        message: msg
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTabKeyDown = (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = activeTab === 'upload' ? 'edit' : 'upload';
      setActiveTab(next);
      (next === 'upload' ? uploadTabRef : editTabRef).current?.focus();
    }
  };

  return (
    <ModalDialog
      open={isOpen}
      onClose={close}
      title="Your Master Resume"
      subtitle="Used to check job fit and build tailored resumes for each application"
      icon={
        <div
          style={{
            width: 40,
            height: 40,
            borderRadius: 11,
            background: 'var(--success-bg)',
            color: 'var(--success)',
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0
          }}
        >
          <FileText size={20} />
        </div>
      }
      footer={
        activeTab === 'edit' ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={close}>
              Cancel
            </button>
            <button type="submit" form="resume-text-form" className="btn btn-primary" disabled={saving}>
              {saving ? <Loader2 size={15} className="spin-animation" /> : <CheckCircle2 size={15} />}
              <span>{saving ? 'Saving...' : 'Save Resume'}</span>
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-secondary" onClick={close}>
            Done
          </button>
        )
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {modalError && (
          <div
            role="alert"
            style={{
              padding: '10px 14px',
              borderRadius: 10,
              background: 'var(--danger-bg)',
              border: '1px solid var(--danger-border)',
              color: 'var(--danger)',
              fontSize: '0.84rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: 8
            }}
          >
            <AlertCircle size={16} style={{ flexShrink: 0 }} />
            <span>{modalError}</span>
          </div>
        )}
        {pdfReviewHint && !modalError && (
          <div
            role="status"
            style={{
              padding: '10px 14px',
              borderRadius: 10,
              background: 'var(--info-bg)',
              border: '1px solid var(--info-border)',
              color: 'var(--info)',
              fontSize: '0.84rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: 8
            }}
          >
            <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
            <span>{pdfReviewHint}</span>
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div className="tablist" role="tablist" aria-label="Resume input method" onKeyDown={handleTabKeyDown}>
            <button
              ref={uploadTabRef}
              type="button"
              role="tab"
              id="tab-upload-pdf"
              aria-selected={activeTab === 'upload'}
              tabIndex={activeTab === 'upload' ? 0 : -1}
              className="tab-btn"
              onClick={() => setActiveTab('upload')}
            >
              <Upload size={15} />
              <span>Upload PDF</span>
            </button>
            <button
              ref={editTabRef}
              type="button"
              role="tab"
              id="tab-edit-text"
              aria-selected={activeTab === 'edit'}
              tabIndex={activeTab === 'edit' ? 0 : -1}
              className="tab-btn"
              onClick={() => setActiveTab('edit')}
            >
              <FileText size={15} />
              <span>Paste or Edit Text</span>
            </button>
          </div>

          {hasResume ? (
            <span className="pill pill-success">
              <CheckCircle2 size={13} /> {config?.cv_word_count || wordCount} words ready
            </span>
          ) : (
            <span className="pill pill-warning">
              <AlertCircle size={13} /> No resume added yet
            </span>
          )}
        </div>

        <div role="tabpanel" aria-labelledby="tab-upload-pdf" hidden={activeTab !== 'upload'}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                if (e.dataTransfer.files?.[0]) handlePdfUpload(e.dataTransfer.files[0]);
              }}
              style={{
                border: `2px dashed ${dragActive ? 'var(--accent)' : 'var(--success-border)'}`,
                borderRadius: 16,
                padding: '34px 20px',
                textAlign: 'center',
                background: dragActive ? 'var(--accent-soft)' : 'var(--success-bg)',
                transition: 'all 0.16s ease'
              }}
            >
              <input
                type="file"
                ref={fileInputRef}
                accept=".pdf,application/pdf"
                className="visually-hidden"
                aria-label="Choose resume PDF file"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) handlePdfUpload(file);
                }}
              />
              <div
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: 14,
                  background: 'var(--surface)',
                  color: 'var(--success)',
                  display: 'grid',
                  placeItems: 'center',
                  margin: '0 auto 12px',
                  boxShadow: 'var(--shadow-sm)'
                }}
              >
                {uploading ? <Loader2 size={24} className="spin-animation" /> : <Upload size={24} />}
              </div>
              <h3 style={{ margin: '0 0 6px', fontSize: '1rem', fontWeight: 700 }}>
                {uploading ? 'Reading your resume...' : 'Drop your PDF resume here'}
              </h3>
              <p style={{ margin: '0 0 16px', fontSize: '0.84rem', color: 'var(--text-soft)' }}>
                We automatically read your skills, projects, and experience from standard PDFs.
              </p>
              <button
                type="button"
                className="btn btn-primary"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={15} />
                <span>{uploading ? 'Importing...' : 'Choose PDF File'}</span>
              </button>
            </div>

            {hasResume && (
              <div
                style={{
                  padding: '12px 16px',
                  borderRadius: 12,
                  background: 'var(--surface-2)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.84rem' }}>
                  <Sparkles size={16} style={{ color: 'var(--success)' }} />
                  <span>Your current resume ({config?.cv_word_count || wordCount} words) is saved locally.</span>
                </div>
                <button type="button" className="btn btn-soft btn-sm" onClick={() => setActiveTab('edit')}>
                  View or Edit Text
                </button>
              </div>
            )}
          </div>
        </div>

        <div role="tabpanel" aria-labelledby="tab-edit-text" hidden={activeTab !== 'edit'}>
          <form id="resume-text-form" onSubmit={handleSaveText} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <label htmlFor={textareaId} className="field-label">
                Paste or edit your resume details
              </label>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setCvText(STARTER_RESUME_GUIDE)}
              >
                Insert Blank Guide
              </button>
            </div>
            <textarea
              id={textareaId}
              name="cv_content"
              className="textarea"
              rows={12}
              value={cvText}
              onChange={(e) => setCvText(e.target.value)}
              placeholder="Paste your name, skills, projects, experience, and education here..."
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              <span>
                {hasPlaceholders
                  ? 'Replace all [[...]] placeholders with your real details before saving.'
                  : trimmedLength < 200
                    ? `Add ${200 - trimmedLength} more characters for accurate AI matching.`
                    : 'Looks good — enough detail for accurate AI matching.'}
              </span>
              <span style={{ fontFamily: 'var(--font-mono)' }}>{wordCount} words</span>
            </div>
          </form>
        </div>
      </div>
    </ModalDialog>
  );
}
