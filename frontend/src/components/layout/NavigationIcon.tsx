import { Activity, Archive, Building, ClipboardCheck, FileText, Inbox, ListOrdered, ShoppingCart, Tags, Bell, BookOpen, BriefcaseBusiness, Building2, CalendarDays, ChartNoAxesCombined, ClipboardList, CreditCard, Home, Layers, Package, Settings, ShieldCheck, Truck, Users, UserRound } from 'lucide-react';
const icons = {
  '/dashboard': Home, '/customers': Users, '/services': Tags, '/queue': ListOrdered,
  '/appointments': CalendarDays, '/attendance': Activity, '/hr': BriefcaseBusiness,
  '/ledger': CreditCard, '/crm': Inbox, '/inventory': Package, '/suppliers': Truck,
  '/tasks': ClipboardCheck, '/purchasing': ShoppingCart, '/staff': UserRound, '/reports': ChartNoAxesCombined,
  '/settings': Settings, '/notifications': Bell, '/help': BookOpen, '/roles': ShieldCheck,
  '/audit': FileText, '/billing': CreditCard, '/branches': Building, '/commercial/requests': ClipboardList,
  '/commercial/renewals': Archive, '/custom-fields': Layers,
};
export function NavigationIcon({ path }: { path: string }) {
  const Icon = icons[path as keyof typeof icons] ?? Building2;
  return <Icon size={19} aria-hidden="true" />;
}
