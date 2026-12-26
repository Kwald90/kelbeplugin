// ApexCharts, loaded the first time a screen draws a chart (vendor/apexcharts-4.7.0/README.md).
const DIR = 'vendor/apexcharts-4.7.0';
let loading = null;

/** The ApexCharts class, with its stylesheet in place. */
export function loadApex() {
  loading ||= (async () => {
    if (!document.getElementById('apexcharts-css')) {
      const link = Object.assign(document.createElement('link'), { id: 'apexcharts-css', rel: 'stylesheet', href: `${DIR}/apexcharts.css` });
      await new Promise((resolve) => { link.onload = resolve; link.onerror = resolve; document.head.append(link); });
    }
    const Apex = (await import(`../../${DIR}/apexcharts.esm.js`)).default;
    // It adds a <style> for its own legend to every chart, even with the legend off, and our page policy
    // blocks it. We draw our legends in HTML, so that step is switched off (once, for every chart).
    const helpers = new Apex(document.createElement('div'), { chart: { type: 'line' }, series: [] }).legend?.legendHelpers;
    if (helpers) Object.getPrototypeOf(helpers).appendToForeignObject = () => {};
    return Apex;
  })().catch((e) => { loading = null; throw e; });
  return loading;
}

/** Is the page dark right now (the person's choice, else the device's)? */
export const isDark = () => {
  const t = document.documentElement.dataset.theme;
  return t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
};
export const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
/** Series colours, checked for colour blindness on both surfaces; the grey is "everyone else". */
export const seriesColors = () => (isDark() ? ['#338ced', '#e76624', '#00a888', '#8e8e93'] : ['#257de0', '#f47230', '#00b894', '#8a8478']);
