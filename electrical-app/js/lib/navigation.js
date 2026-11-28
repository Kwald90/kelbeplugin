// Navigation choices use already permission-filtered, company-enabled modules.
// Keep locked modules visible so the existing route can explain plan availability.
//
// Phones and iPad portrait get a bottom tab bar: Today, Jobs, Time, Files, then More (tabNavigation).
// Wide screens get the grouped sidebar (every visible module). More is a screen listing everything.

/** Sidebar and More labels. Today is the home (My day); the office dashboard is "Dashboard". */
export function navigationLabel(module) {
  return ({ dashboard: 'Dashboard', today: 'Today', clients: 'Customers' })[module.id] || module.title;
}

/** Short tab-bar labels (one word where possible). */
export function tabLabel(module) {
  return ({ dashboard: 'Today', today: 'Today', time: 'Time', clients: 'Customers', drawings: 'Plans', schedule: 'Schedule', invoices: 'Invoices', calcs: 'Calcs' })[module.id] || module.title;
}

/** Tab-bar glyphs: the home is a house wherever it lands. */
export const TAB_ICONS = { today: 'home', dashboard: 'home', jobs: 'briefcase', time: 'clock', files: 'folder', clients: 'users', schedule: 'calendar', drawings: 'pen', invoices: 'receipt' };

/** The role's preferred destinations, used to top up the tab bar when a core tab is not available. */
export function primaryNavigation(modules, role) {
  const preferred = ['electrician', 'apprentice'].includes(role)
    ? ['today', 'jobs', 'time', 'drawings']
    : role === 'foreman'
      ? ['today', 'jobs', 'schedule', 'time']
      : ['dashboard', 'clients', 'jobs', 'invoices'];
  const ids = [...preferred, ...modules.map((m) => m.id)];
  const seen = new Set();
  return ids.flatMap((id) => {
    const module = modules.find((m) => m.id === id);
    if (!module || seen.has(id)) return [];
    seen.add(id);
    return [module];
  }).slice(0, 4);
}

/** The home screen: Today (My day) when this person has it, else the dashboard. */
export function homeModule(modules) {
  return modules.find((m) => m.id === 'today') || modules.find((m) => m.id === 'dashboard') || null;
}

/**
 * The four tabs before More, for every role: Today, Jobs, Time, Files. A tab the person cannot
 * open (role, module switch) is replaced by the role's next preferred destination, so the bar
 * never has holes and never shows something the person can't use.
 */
export function tabNavigation(modules, role) {
  const pick = [homeModule(modules), ...['jobs', 'time', 'files'].map((id) => modules.find((m) => m.id === id))].filter(Boolean);
  for (const m of [...primaryNavigation(modules, role), ...modules]) {
    if (pick.length >= 4) break;
    if (!pick.includes(m) && !(m.id === 'dashboard' && pick.some((p) => p.id === 'today'))) pick.push(m);
  }
  return pick.slice(0, 4);
}

/** Which tab is selected for a route: its own tab, else More. */
export function activeTab(tabIds, routeId) {
  return tabIds.includes(routeId) ? routeId : 'more';
}

/**
 * Push, pop or fade between two routes ({ id, depth }). Deeper in the same screen pushes,
 * shallower pops; switching tabs fades; opening a screen from More pushes.
 */
export function transitionFor(prev, next, tabIds = []) {
  if (!prev || !next) return null;
  if (prev.id === next.id) return next.depth > prev.depth ? 'push' : next.depth < prev.depth ? 'pop' : null;
  if (next.id === 'more' || tabIds.includes(next.id)) return next.depth > 0 ? 'push' : 'fade';
  if (prev.id === 'more') return 'push';
  return 'fade';
}
