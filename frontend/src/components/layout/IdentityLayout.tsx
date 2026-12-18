import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BrandLockup } from '../brand/Brand';
import { ThemeMenu } from '../ui/ThemeControl';
import './IdentityLayout.css';

export function IdentityLayout({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return <main className="identity-layout">
    <header className="identity-top">
      <Link to="/" aria-label="EkaVio home"><BrandLockup /></Link>
      <ThemeMenu />
    </header>
    <section className="identity-card" aria-labelledby="identity-title">
      <div className="identity-heading">
        <h1 id="identity-title">{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {children}
      <footer><Link to="/privacy">Privacy overview</Link></footer>
    </section>
  </main>;
}
