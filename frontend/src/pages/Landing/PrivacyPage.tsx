import { Link } from 'react-router-dom';
import { PublicFooter } from './PublicFooter';

const topics = [
  ['access-requests', 'Access requests', 'The business and contact details you submit are used to review your request and discuss terms. The owner email is used for mailbox verification during setup. Please keep patient records, payment credentials and other sensitive information out of notes.'],
  ['workspace-data', 'Workspace records', 'Authorized members work with records for their organization and branch. Platform operators review commercial requests and agreements.'],
  ['browser-storage', 'Browser storage', 'An HttpOnly cookie supports session renewal. Access tokens are held in memory. Your device may store appearance preferences and browser state needed for session recovery.'],
  ['staging', 'Staging use', 'Use fictional records only. Contact your EkaVio operator if you have questions about the staging environment or the handling of information you submitted.'],
] as const;

export default function PrivacyPage() {
  return <>
    <article className="public-container public-section public-copy">
      <header className="public-section-intro">
        <p className="public-eyebrow">EkaVio staging</p>
        <h1>Privacy overview</h1>
        <p>How this staging experience uses the information you provide.</p>
      </header>
      <nav className="privacy-topics" aria-label="Privacy topics">
        {topics.map(([id, label]) => <a className="quiet-button" href={'#' + id} key={id}>{label}</a>)}
      </nav>
      <div className="privacy-sections">
        {topics.map(([id, label, body]) => <section key={id} id={id} aria-labelledby={id + '-heading'}>
          <h2 id={id + '-heading'}>{label}</h2><p>{body}</p>
        </section>)}
      </div>
      <Link className="public-text-link" to="/">Back to product</Link>
    </article>
    <PublicFooter />
  </>;
}
