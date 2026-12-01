import Home from '../../components/Home'
import { SECTIONS } from '../../components/sections'

export const dynamicParams = false

export function generateStaticParams() {
  return SECTIONS.filter((s) => s.path).map((s) => ({ section: s.path }))
}

export default function SectionPage() {
  return <Home />
}
