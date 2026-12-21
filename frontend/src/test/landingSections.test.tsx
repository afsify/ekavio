import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicLayout } from '../components/layout/PublicLayout';
import { FaqSection } from '../pages/Landing/FaqSection';
import { FeaturesSection } from '../pages/Landing/FeaturesSection';
import { HeroSection } from '../pages/Landing/HeroSection';
import { useAppStore } from '../store/useAppStore';

const page = () => <MemoryRouter><HeroSection /><FeaturesSection /><FaqSection /></MemoryRouter>;

afterEach(() => vi.unstubAllGlobals());

describe('public landing content', () => {
  it('has one primary heading and truthful calls to action', () => {
    render(page());
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    const heading = 'Keep the workday in view.';
    const hero = screen.getByRole('region', { name: heading });
    expect(within(hero).getByRole('heading', { name: heading, level: 1 })).toBeTruthy();
    expect(within(hero).getByRole('link', { name: /Request Access/ }).getAttribute('href')).toBe('#pricing');
    expect(within(hero).getByRole('link', { name: 'See what is included' }).getAttribute('href')).toBe('#modules');
    expect(within(hero).getByText('Staging access is reviewed by an operator.')).toBeTruthy();
  });

  it('presents exactly eight capabilities and distinguishes them from the shared workspace', () => {
    render(page());
    const modules = within(screen.getByRole('region', { name: 'Tools for the way you work' }));
    expect(modules.getByText('Customers, services, roles and branches form the workspace. Additional capabilities depend on your plan, enabled modules and permissions.')).toBeTruthy();
    const items = within(modules.getByRole('list')).getAllByRole('listitem');
    expect(items.map(item => within(item).getByRole('heading', { level: 3 }).textContent)).toEqual([
      'Queue & appointments', 'Tasks', 'Customer Dues', 'Inventory',
      'Staff Attendance', 'CRM & follow-ups', 'Purchasing', 'HR Plus',
    ]);
  });

  it('labels the illustration and makes no invented commercial, certification or metric claims', () => {
    const { container } = render(page());
    const figure = screen.getByRole('figure', { name: 'From booking to service' });
    expect(figure.querySelector('figcaption')?.textContent).toBe('Illustration only. Not live customer data.');
    const steps = within(figure).getByRole('list');
    expect(steps.tagName).toBe('OL');
    expect(within(steps).getAllByRole('listitem')).toHaveLength(3);
    expect(within(figure).queryByRole('link')).toBeNull();
    expect(within(figure).queryByRole('button')).toBeNull();
    expect(container.textContent).not.toMatch(/₹|trusted by|testimonial|ISO ?27001|SOC ?2|GDPR|HIPAA|\d+(\.\d+)?\s?%|uptime of/i);
    expect(screen.getByText('Not yet. This staging experience does not change the current NO-GO decision for real customer data.')).toBeTruthy();
  });
});

describe('public navigation section state', () => {
  it('marks the section in view as the current location and clears it', () => {
    let notify: IntersectionObserverCallback = () => undefined;
    class FakeObserver { constructor(callback: IntersectionObserverCallback) { notify = callback; } observe() {} disconnect() {} unobserve() {} }
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    useAppStore.setState({ user: null, theme: { mode: 'light', primaryColor: '#4F46E5' } });
    render(<MemoryRouter><PublicLayout><section id="modules">Modules</section></PublicLayout></MemoryRouter>);
    const modules = () => screen.getAllByRole('link', { name: 'Modules' })[0];
    expect(modules().getAttribute('aria-current')).toBeNull();
    const entry = (isIntersecting: boolean) => [{ isIntersecting, intersectionRatio: .6, target: { id: 'modules' } }] as unknown as IntersectionObserverEntry[];
    act(() => notify(entry(true), {} as IntersectionObserver));
    expect(modules().getAttribute('aria-current')).toBe('location');
    expect(screen.getAllByRole('link', { name: 'Product' })[0].getAttribute('aria-current')).toBeNull();
    act(() => notify(entry(false), {} as IntersectionObserver));
    expect(modules().getAttribute('aria-current')).toBeNull();
  });
});
