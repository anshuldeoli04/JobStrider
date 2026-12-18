import { useEffect, useState } from 'react';
import {
  BriefcaseBusiness,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  FileText,
  Loader2,
  Mail,
  MapPin,
  Sparkles,
  Trash2,
  AlertTriangle
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { api } from '../../api/client';
import ModalDialog from './ModalDialog';
import { STATUS_OPTIONS, getGradeLabel, getStatusLabel, isSafeUrl } from '../../utils/jobHelpers';
import { findMatchingAffiliateTracks, MOCK_INTERVIEW_PARTNER } from '../../utils/affiliatePartners';
import { AffiliateSkillCard, MockInterviewCard } from './AffiliateSkillCard';

export default function JobDetailDrawer() {
  const job = useAppStore((state) => state.selectedJob);
  const close = useAppStore((state) => state.closeJobDetail);
  const updateStatus = useAppStore((state) => state.updateStatus);
  const deleteApplication = useAppStore((state) => state.deleteApplication);
  const runResume = useAppStore((state) => state.runResume);
  const tailoringId = useAppStore((state) => state.tailoringId);
  const openResumePreview = useAppStore((state) => state.openResumePreview);
  const pushToast = useAppStore((state) => state.pushToast);

  const [atsInfo, setAtsInfo] = useState(null);
  const [loadingAts, setLoadingAts] = useState(false);
  const [outreachInfo, setOutreachInfo] = useState(null);
  const [loadingOutreach, setLoadingOutreach] = useState(false);
  const [prepLoading, setPrepLoading] = useState(false);
  const [generatedPrep, setGeneratedPrep] = useState(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    setAtsInfo(null);
    setOutreachInfo(null);
    setGeneratedPrep(null);
    setConfirmingDelete(false);
  }, [job?.id]);

  const grade = (job?.grade || 'C').toUpperCase();
  const score = Number(job?.score || 0);
  const isTailoring = Boolean(job && tailoringId === job.id);
  const applyLink = job?.apply_url || job?.url;
  const cleanLocation = String(job?.location || 'Remote / India').replace(/\s+/g, ' ').trim();
  const normalizedStatus =
    job?.status === 'discovered' || job?.status === 'new' ? 'evaluated' : job?.status || 'evaluated';
  const badgeText =
    normalizedStatus !== 'evaluated' ? getStatusLabel(normalizedStatus) : (job?.verdict || getGradeLabel(grade));
  const activePrep = generatedPrep || job?.interview_prep;

  const handleLoadAts = async () => {
    if (!job?.id) return;
    setLoadingAts(true);
    try {
      const res = await api.getAtsReport(job.id);
      setAtsInfo(res);
    } catch (err) {
      pushToast({ type: 'error', title: 'ATS audit failed', message: err?.response?.data?.error || err.message });
    } finally {
      setLoadingAts(false);
    }
  };

  const handleLoadOutreach = async () => {
    if (!job?.id) return;
    setLoadingOutreach(true);
    try {
      const res = await api.getOutreachDrafts(job.id);
      setOutreachInfo(res);
    } catch (err) {
      pushToast({ type: 'error', title: 'Outreach draft failed', message: err?.response?.data?.error || err.message });
    } finally {
      setLoadingOutreach(false);
    }
  };

  const handleGeneratePrep = async () => {
    if (!job?.id) return;
    setPrepLoading(true);
    try {
      const res = await api.generateInterviewPrep(job.id);
      if (Array.isArray(res?.applications)) {
        const nextApps = res.applications;
        const updatedJob = nextApps.find((item) => String(item.id) === String(job.id));
        useAppStore.setState((state) => ({
          applications: nextApps,
          selectedJob:
            state.selectedJob && String(state.selectedJob.id) === String(job.id)
              ? updatedJob || (res.prepData ? { ...state.selectedJob, interview_prep: res.prepData } : state.selectedJob)
              : state.selectedJob
        }));
      } else if (res?.prepData) {
        useAppStore.setState((state) => ({
          applications: state.applications.map((item) =>
            String(item.id) === String(job.id) ? { ...item, interview_prep: res.prepData } : item
          ),
          selectedJob:
            state.selectedJob && String(state.selectedJob.id) === String(job.id)
              ? { ...state.selectedJob, interview_prep: res.prepData }
              : state.selectedJob
        }));
      }
      if (res?.prepData) {
        setGeneratedPrep(res.prepData);
        pushToast({ type: 'success', title: 'Interview prep ready', message: 'Generated STAR stories and technical questions.' });
      }
    } catch (err) {
      pushToast({ type: 'error', title: 'Interview prep failed', message: err?.response?.data?.error || err.message });
    } finally {
      setPrepLoading(false);
    }
  };

  const copyText = (text, label) => {
    if (!text) return;
    if (!navigator.clipboard?.writeText) {
      pushToast({ type: 'error', title: 'Copy failed', message: 'Clipboard access is unavailable in this browser context.' });
      return;
    }
    navigator.clipboard.writeText(text).then(
      () => pushToast({ type: 'success', title: 'Copied', message: `${label} copied to clipboard.` }),
      () => pushToast({ type: 'error', title: 'Copy failed', message: `Could not copy ${label.toLowerCase()} to clipboard.` })
    );
  };

  return (
    <ModalDialog
      open={Boolean(job)}
      onClose={close}
      variant="drawer"
      title={job ? `${job.company || 'Company'} — ${job.role || 'Role'}` : 'Job Details'}
      subtitle={job ? `${cleanLocation} • ${job.salary_estimate || 'Salary not listed'}` : ''}
      icon={<span className={`grade-badge grade-${grade.toLowerCase()}`}>{grade}</span>}
      footer={
        job ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8, flexWrap: 'wrap' }}>
            {confirmingDelete ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.8rem', color: 'var(--danger)', fontWeight: 600 }}>Remove this job?</span>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => {
                    setConfirmingDelete(false);
                    deleteApplication(job.id);
                  }}
                >
                  Confirm
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setConfirmingDelete(false)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ color: 'var(--danger)' }}
                onClick={() => setConfirmingDelete(true)}
              >
                <Trash2 size={14} />
                <span>Remove</span>
              </button>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {isSafeUrl(applyLink) ? (
                <a href={applyLink} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm">
                  <span>Open Job Post</span>
                  <ExternalLink size={14} />
                </a>
              ) : null}

              {(job.resume_pdf || job.resume_html) ? (
                <button
                  type="button"
                  className="btn btn-soft btn-sm"
                  onClick={() =>
                    openResumePreview({
                      title: `${job.company} — ${job.role} Resume`,
                      htmlUrl: job.resume_html,
                      pdfUrl: job.resume_pdf,
                      atsReport: job.ats_report
                    })
                  }
                >
                  <Eye size={14} />
                  <span>Preview Resume</span>
                </button>
              ) : null}

              {job.resume_pdf ? (
                <a href={job.resume_pdf} download className="btn btn-success btn-sm">
                  <Download size={14} />
                  <span>Download PDF</span>
                </a>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={isTailoring}
                  onClick={() => runResume({ applicationId: job.id })}
                >
                  {isTailoring ? <Loader2 size={14} className="spin-animation" /> : <Sparkles size={14} />}
                  <span>{isTailoring ? 'Building Resume...' : 'Tailor Resume'}</span>
                </button>
              )}
            </div>
          </div>
        ) : null
      }
    >
      {job ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {/* Score + Status Summary Card */}
          <div
            style={{
              padding: 16,
              borderRadius: 14,
              background: 'var(--surface-2)',
              border: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 14,
              flexWrap: 'wrap'
            }}
          >
            <div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: 600 }}>
                AI MATCH SCORE
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 2 }}>
                <span style={{ fontSize: '1.65rem', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>
                  {score.toFixed(1)} / 10
                </span>
                <span className="pill pill-accent" style={{ cursor: 'default' }}>
                  {badgeText}
                </span>
              </div>
            </div>

            <div className="field-group" style={{ minWidth: 150 }}>
              <label htmlFor="drawer-status-select" className="field-label" style={{ fontSize: '0.76rem' }}>
                Application Status
              </label>
              <select
                id="drawer-status-select"
                className="select-compact"
                value={job.status === 'discovered' || job.status === 'new' ? 'evaluated' : job.status || 'evaluated'}
                onChange={(e) => updateStatus(job.id, e.target.value)}
              >
                {STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Meta badges */}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: '0.84rem', color: 'var(--text-soft)' }}>
            <span className="pill" style={{ cursor: 'default' }}>
              <MapPin size={13} /> {cleanLocation}
            </span>
            <span className="pill" style={{ cursor: 'default' }}>
              <BriefcaseBusiness size={13} /> {job.salary_estimate || 'Salary not listed'}
            </span>
          </div>

          {/* Fit Summary */}
          <div>
            <h3 style={{ margin: '0 0 6px', fontSize: '0.94rem', fontWeight: 700 }}>Why This Matches (or Doesn&apos;t)</h3>
            <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text-soft)', lineHeight: 1.6 }}>
              {job.fit_summary || 'Run a full job check to generate a detailed written breakdown.'}
            </p>
          </div>

          {/* Strengths */}
          {Array.isArray(job.strengths) && job.strengths.length > 0 && (
            <div>
              <h3 style={{ margin: '0 0 8px', fontSize: '0.92rem', fontWeight: 700, color: 'var(--success)' }}>
                Your Strengths for This Role
              </h3>
              <div className="chip-list">
                {job.strengths.map((item, idx) => (
                  <span key={idx} className="pill pill-success" style={{ cursor: 'default' }}>
                    <CheckCircle2 size={13} /> {item}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Gaps */}
          {Array.isArray(job.gaps) && job.gaps.length > 0 && (
            <div>
              <h3 style={{ margin: '0 0 8px', fontSize: '0.92rem', fontWeight: 700, color: 'var(--warning)' }}>
                Missing Skills / Things to Prepare
              </h3>
              <div className="chip-list">
                {job.gaps.map((item, idx) => (
                  <span key={idx} className="pill pill-warning" style={{ cursor: 'default' }}>
                    <AlertTriangle size={13} /> {item}
                  </span>
                ))}
              </div>
              {findMatchingAffiliateTracks(job.gaps).map((track, idx) => (
                <AffiliateSkillCard key={idx} track={track} />
              ))}
            </div>
          )}

          {/* Interview Prep */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, fontSize: '0.92rem', fontWeight: 700 }}>Interview Prep &amp; Questions</h3>
              <button
                type="button"
                className="btn btn-soft btn-sm"
                disabled={prepLoading}
                onClick={handleGeneratePrep}
              >
                {prepLoading ? <Loader2 size={13} className="spin-animation" /> : <Sparkles size={13} />}
                <span>{prepLoading ? 'Generating...' : activePrep && !Array.isArray(activePrep) ? 'Refresh Prep Dossier' : 'Generate AI Prep Dossier'}</span>
              </button>
            </div>
            {Array.isArray(activePrep) && activePrep.length > 0 ? (
              <ol style={{ margin: 0, paddingInlineStart: 20, display: 'flex', flexDirection: 'column', gap: 6, fontSize: '0.88rem', color: 'var(--text-soft)' }}>
                {activePrep.map((q, idx) => (
                  <li key={idx}>{typeof q === 'string' ? q : q.question || JSON.stringify(q)}</li>
                ))}
              </ol>
            ) : activePrep && typeof activePrep === 'object' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {activePrep.company_overview && (
                  <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-soft)' }}>
                    <strong>Company Context:</strong> {activePrep.company_overview}
                  </p>
                )}
                {activePrep.role_mission && (
                  <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-soft)' }}>
                    <strong>Role Mission:</strong> {activePrep.role_mission}
                  </p>
                )}

                {Array.isArray(activePrep.behavioral_questions) && activePrep.behavioral_questions.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <strong style={{ fontSize: '0.84rem' }}>Behavioral Questions (STAR Stories)</strong>
                    {activePrep.behavioral_questions.map((bq, idx) => (
                      <div
                        key={idx}
                        style={{
                          padding: 10,
                          borderRadius: 10,
                          background: 'var(--surface-2)',
                          border: '1px solid var(--border)',
                          fontSize: '0.83rem',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <strong>{bq.question}</strong>
                          {bq.target_competency && (
                            <span className="pill pill-accent" style={{ cursor: 'default', fontSize: '0.7rem', padding: '2px 7px' }}>
                              {bq.target_competency}
                            </span>
                          )}
                        </div>
                        {bq.star_story && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, color: 'var(--text-soft)' }}>
                            {bq.star_story.situation && <div><strong>Situation:</strong> {bq.star_story.situation}</div>}
                            {bq.star_story.task && <div><strong>Task:</strong> {bq.star_story.task}</div>}
                            {bq.star_story.action && <div><strong>Action:</strong> {bq.star_story.action}</div>}
                            {bq.star_story.result && <div><strong>Result:</strong> {bq.star_story.result}</div>}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {Array.isArray(activePrep.technical_questions) && activePrep.technical_questions.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <strong style={{ fontSize: '0.84rem' }}>Technical Deep Dives</strong>
                    {activePrep.technical_questions.map((tq, idx) => (
                      <div
                        key={idx}
                        style={{
                          padding: 10,
                          borderRadius: 10,
                          background: 'var(--surface-2)',
                          border: '1px solid var(--border)',
                          fontSize: '0.83rem',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <strong>{tq.question}</strong>
                          {tq.topic && (
                            <span className="pill" style={{ cursor: 'default', fontSize: '0.7rem', padding: '2px 7px' }}>
                              {tq.topic}
                            </span>
                          )}
                        </div>
                        {Array.isArray(tq.key_talking_points) && tq.key_talking_points.length > 0 && (
                          <ul style={{ margin: '2px 0 0', paddingInlineStart: 18, color: 'var(--text-soft)' }}>
                            {tq.key_talking_points.map((pt, pIdx) => (
                              <li key={pIdx}>{pt}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {Array.isArray(activePrep.gap_bridges) && activePrep.gap_bridges.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <strong style={{ fontSize: '0.84rem', color: 'var(--warning)' }}>Skill Gap Bridges</strong>
                    {activePrep.gap_bridges.map((gb, idx) => (
                      <div
                        key={idx}
                        style={{
                          padding: 10,
                          borderRadius: 10,
                          background: 'var(--surface-2)',
                          border: '1px solid var(--warning-border)',
                          fontSize: '0.83rem'
                        }}
                      >
                        <div style={{ fontWeight: 700, marginBottom: 4 }}>{gb.missing_skill}</div>
                        <div style={{ color: 'var(--text-soft)' }}>{gb.suggested_bridge}</div>
                      </div>
                    ))}
                  </div>
                )}

                {Array.isArray(activePrep.questions_for_interviewer) && activePrep.questions_for_interviewer.length > 0 && (
                  <div>
                    <strong style={{ fontSize: '0.84rem' }}>Questions to Ask the Interviewer</strong>
                    <ol style={{ margin: '4px 0 0', paddingInlineStart: 20, display: 'flex', flexDirection: 'column', gap: 4, fontSize: '0.84rem', color: 'var(--text-soft)' }}>
                      {activePrep.questions_for_interviewer.map((q, idx) => (
                        <li key={idx}>{q}</li>
                      ))}
                    </ol>
                  </div>
                )}
              </div>
            ) : (
              <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-muted)' }}>
                Generate a tailored dossier with STAR stories, technical deep-dives, and gap bridges.
              </p>
            )}

            {score >= 6.5 && <MockInterviewCard partner={MOCK_INTERVIEW_PARTNER} />}
          </div>

          {/* Outreach & ATS Audit Tools */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={loadingOutreach}
                onClick={handleLoadOutreach}
              >
                {loadingOutreach ? <Loader2 size={13} className="spin-animation" /> : <Mail size={13} />}
                <span>{loadingOutreach ? 'Drafting...' : 'Outreach & Follow-up Drafts'}</span>
              </button>

              {job.resume_pdf && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={loadingAts}
                  onClick={handleLoadAts}
                >
                  {loadingAts ? <Loader2 size={13} className="spin-animation" /> : <FileCheck2 size={13} />}
                  <span>{loadingAts ? 'Auditing...' : 'ATS Resume Audit'}</span>
                </button>
              )}
            </div>

            {atsInfo && (
              <div style={{ padding: 12, borderRadius: 12, background: 'var(--surface-2)', border: '1px solid var(--border)', fontSize: '0.84rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <strong>ATS Audit Score</strong>
                  <span className="pill pill-success" style={{ cursor: 'default' }}>
                    {atsInfo.atsScore != null ? `${atsInfo.atsScore}/100` : 'N/A'}
                  </span>
                </div>
                {(() => {
                  const issues =
                    atsInfo.atsReport?.issues?.length
                      ? atsInfo.atsReport.issues
                      : atsInfo.atsReport?.recommendations?.length
                      ? atsInfo.atsReport.recommendations
                      : atsInfo.atsReport?.flags?.length
                      ? atsInfo.atsReport.flags
                      : [];
                  return issues.length > 0 ? (
                    <ul style={{ margin: '4px 0 0', paddingInlineStart: 18, color: 'var(--warning)' }}>
                      {issues.map((issue, i) => (
                        <li key={i}>{issue}</li>
                      ))}
                    </ul>
                  ) : (
                    <span style={{ color: 'var(--text-soft)' }}>
                      {atsInfo.message || 'Formatting and parsability checks passed.'}
                    </span>
                  );
                })()}
              </div>
            )}

            {outreachInfo && (
              <div style={{ padding: 12, borderRadius: 12, background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 10, fontSize: '0.84rem' }}>
                {outreachInfo.linkedIn && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <strong>LinkedIn Connect Note</strong>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyText(outreachInfo.linkedIn, 'LinkedIn note')}>
                        <Copy size={12} /> Copy
                      </button>
                    </div>
                    <p style={{ margin: 0, color: 'var(--text-soft)', whiteSpace: 'pre-wrap' }}>{outreachInfo.linkedIn}</p>
                  </div>
                )}
                {outreachInfo.email && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <strong>Follow-up Email ({outreachInfo.email.subject})</strong>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyText(`Subject: ${outreachInfo.email.subject}\n\n${outreachInfo.email.body}`, 'Follow-up email')}>
                        <Copy size={12} /> Copy
                      </button>
                    </div>
                    <p style={{ margin: 0, color: 'var(--text-soft)', whiteSpace: 'pre-wrap' }}>{outreachInfo.email.body}</p>
                  </div>
                )}
                {outreachInfo.coverNote && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <strong>Tailored Cover Note</strong>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyText(outreachInfo.coverNote, 'Cover note')}>
                        <Copy size={12} /> Copy
                      </button>
                    </div>
                    <p style={{ margin: 0, color: 'var(--text-soft)', whiteSpace: 'pre-wrap' }}>{outreachInfo.coverNote}</p>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Action Items & Negotiation */}
          {(job.negotiation_note || (Array.isArray(job.action_items) && job.action_items.length > 0)) && (
            <div
              style={{
                padding: 14,
                borderRadius: 12,
                background: 'var(--surface-2)',
                border: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10
              }}
            >
              {job.negotiation_note && (
                <div>
                  <strong style={{ fontSize: '0.84rem' }}>Salary &amp; Offer Tip:</strong>
                  <p style={{ margin: '4px 0 0', fontSize: '0.84rem', color: 'var(--text-soft)' }}>
                    {job.negotiation_note}
                  </p>
                </div>
              )}
              {Array.isArray(job.action_items) && job.action_items.length > 0 && (
                <div>
                  <strong style={{ fontSize: '0.84rem' }}>Recommended Next Steps:</strong>
                  <ul style={{ margin: '4px 0 0', paddingInlineStart: 18, fontSize: '0.84rem', color: 'var(--text-soft)' }}>
                    {job.action_items.map((step, idx) => (
                      <li key={idx}>{step}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {job.resume_pdf && (
            <div
              style={{
                padding: 12,
                borderRadius: 12,
                background: 'var(--success-bg)',
                border: '1px solid var(--success-border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap'
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '0.85rem', fontWeight: 600, color: 'var(--success)' }}>
                <FileText size={16} /> Tailored ATS resume ready for {job.company}
              </span>
              <button
                type="button"
                className="btn btn-soft btn-sm"
                disabled={isTailoring}
                onClick={() => runResume({ applicationId: job.id })}
              >
                {isTailoring ? 'Refreshing...' : 'Regenerate'}
              </button>
            </div>
          )}
        </div>
      ) : null}
    </ModalDialog>
  );
}
