// Each section's URL path and element id. Drives the static routes
// (app/[section]), the pre-paint landing jump in layout.js, and the navbar.
export const SECTIONS = [
  { path: '', id: 'section-1', label: 'home' },
  { path: 'about', id: 'section-2', label: 'about' },
  { path: 'projects', id: 'section-3', label: 'projects' },
  { path: 'art', id: 'section-4', label: 'art' },
]

export const hrefOf = (section) => (section.path ? `/${section.path}/` : '/')
