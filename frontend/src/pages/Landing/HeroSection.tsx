import { ArrowDownRight, CalendarDays, Layers, Network } from 'lucide-react';

export function HeroSection() {
  return (
    <section className="public-container public-hero" id="product" aria-labelledby="public-hero-title">
      <div className="public-hero-copy">
        <p className="public-eyebrow">Operations workspace for small businesses</p>
        <h1 id="public-hero-title">Keep the workday in view.</h1>
        <p className="public-lead">Manage customer visits, staff and stock in EkaVio. Each branch has its own working context, with access based on what each team member needs.</p>
        <div className="public-actions">
          <a className="action-link" href="#pricing">Request Access <ArrowDownRight size={16} aria-hidden="true" /></a>
          <a className="quiet-button" href="#modules">See what is included</a>
        </div>
        <p className="public-intake-note">Staging access is reviewed by an operator.</p>
      </div>
      <figure className="public-workday" aria-labelledby="public-preview-title">
        <div className="workday-heading">
          <Layers size={20} aria-hidden="true" />
          <div><h2 id="public-preview-title">From booking to service</h2><p>Example branch workflow</p></div>
        </div>
        <ol className="workday-list">
          <li><CalendarDays aria-hidden="true" /><div><strong>Prepare the appointment</strong><p>Choose a customer, service and branch.</p></div></li>
          <li><Network aria-hidden="true" /><div><strong>Manage the queue</strong><p>Issue a token and track the visit’s status.</p></div></li>
          <li><Layers aria-hidden="true" /><div><strong>Review the branch workload</strong><p>See appointments and queue activity in the workspace.</p></div></li>
        </ol>
        <figcaption className="muted public-small">Illustration only. Not live customer data.</figcaption>
      </figure>
    </section>
  );
}
