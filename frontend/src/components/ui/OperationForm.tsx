import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AdvancedModal } from './AdvancedModal';
import { getErrorMessage, isMutationRecoveryError } from '../../api/errors';

interface Props { className?: string; open: boolean; title: string; children: ReactNode; review: ReactNode; valid: boolean; busy: boolean; dirty: boolean; error?: unknown; retryAdvice?: string; onEditAfterRejection?: () => void; reviewLabel?: string; confirmLabel: string; onConfirm: () => void; onClose: () => void }
/** One dialog, including discard/review states; no nested traps or mobile nav overlap. */
export function OperationForm(props: Props) { return props.open ? <OpenOperationForm {...props} /> : null; }
function OpenOperationForm({ className, title, children, review, valid, busy, dirty, error, onEditAfterRejection, retryAdvice = 'Retry keeps the original command key and values.', reviewLabel = 'Review', confirmLabel, onConfirm, onClose }: Props) {
  const [stage, setStage] = useState<'edit' | 'review' | 'discard'>('edit');
  const content = useRef<HTMLDivElement>(null);
  const submitted = useRef(false);
  const requiresVerification = isMutationRecoveryError(error);
  const canSubmit = valid && !busy && !requiresVerification;
  useEffect(() => { if (!busy) submitted.current = false; }, [busy, error]);
  useEffect(() => { if (stage !== 'edit') content.current?.focus(); }, [stage]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  // Confirmation locks synchronously; mutation pending props arrive later.
  // Escape must not enter discard through the previous render's busy=false.
  const close = () => { if (!busy && !submitted.current) { if (dirty) setStage('discard'); else onClose(); } };
  return (
    <AdvancedModal
      isOpen onClose={close} className={className}
      title={stage === 'discard' ? 'Discard unsaved changes?' : stage === 'review' ? `Review · ${title}` : title}
      size="xl" closeOnEscape={!busy} closeOnBackdropClick={!busy}
      actions={stage === 'discard' ? <>
        <button className="quiet-button" onClick={() => setStage(error ? 'review' : 'edit')}>Keep editing</button>
        <button className="danger-button" onClick={onClose}>Discard changes</button>
      </> : <>
        <button className="quiet-button" disabled={busy} onClick={close}>Cancel</button>
        {stage === 'review' && <button className="quiet-button" disabled={busy || (Boolean(error) && !onEditAfterRejection)} onClick={() => { onEditAfterRejection?.(); setStage('edit'); }}>Back</button>}
        <button className="action-link" disabled={!canSubmit} onClick={() => {
          if (!canSubmit || submitted.current) return;
          if (stage === 'edit') setStage('review');
          else { submitted.current = true; onConfirm(); }
        }}>
          {busy ? 'Saving…' : stage === 'edit' ? reviewLabel : confirmLabel}
        </button>
      </>}
    >
      <div ref={content} tabIndex={-1}>
        {stage === 'discard' ? <p>{requiresVerification
          ? 'Closing this form discards your edits here. Check the record to see whether the submitted change was saved.'
          : 'Changes are not saved. If an earlier request failed after submission, refresh authoritative records before starting a new command.'}</p>
          : <div className="page-stack">
            {stage === 'review' ? <>
              <p className="muted">Check the facts before confirming. The server validates the current workspace and domain rules again.</p>
              {review}
            </> : children}
            {Boolean(error) && <p role="alert" className="error-text">
              {getErrorMessage(error, 'The command could not be completed. Check authoritative records if the outcome is uncertain.')} {!requiresVerification && retryAdvice}
            </p>}
          </div>}
      </div>
    </AdvancedModal>
  );
}
