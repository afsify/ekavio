import { CalendarDays, ClipboardCheck, CreditCard, Inbox, Package, ShoppingCart, Timer, UsersRound } from 'lucide-react';
import { Link } from 'react-router-dom';

const modules = [
  { name: 'Queue & appointments', summary: 'Book services, issue tokens and track visits by branch.', icon: CalendarDays },
  { name: 'Tasks', summary: 'Assign work and follow its progress and history.', icon: ClipboardCheck },
  { name: 'Customer Dues', summary: 'Record dues and payments and review outstanding balances.', icon: CreditCard },
  { name: 'Inventory', summary: 'Track items, branch stock and stock movements.', icon: Package },
  { name: 'Staff Attendance', summary: 'Review check-in and check-out records by branch.', icon: Timer },
  { name: 'CRM & follow-ups', summary: 'Track relationship stages and follow-up work.', icon: Inbox },
  { name: 'Purchasing', summary: 'Manage suppliers, orders and receipts. Stock-linked work requires Inventory.', icon: ShoppingCart },
  { name: 'HR Plus', summary: 'Coordinate work schedules and leave workflows.', icon: UsersRound },
];

export function FeaturesSection() {
  return (
    <section className="public-section public-container" id="modules" aria-labelledby="public-modules-title">
      <header className="public-section-intro">
        <h2 id="public-modules-title">Tools for the way you work</h2>
        <p>Customers, services, roles and branches form the workspace. Additional capabilities depend on your plan, enabled modules and permissions.</p>
      </header>
      <ul className="public-capabilities">
        {modules.map(({ name, summary, icon: Icon }) => (
          <li key={name}>
            <Icon size={21} aria-hidden="true" />
            <div><h3>{name}</h3><p>{summary}</p></div>
          </li>
        ))}
      </ul>
      <aside className="public-capability-note" id="security">
        <p>EkaVio scopes authenticated work to your organization, branch and permissions. Use fictional records in staging.</p>
        <Link className="public-text-link" to="/privacy">Privacy overview</Link>
      </aside>
    </section>
  );
}
