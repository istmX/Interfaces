import { IconArrowUpRight, IconCode, IconSparkles, IconTools } from '@tabler/icons-react'
import { GlowCard } from '@/components/ui/istmx-glow-card'

const destinations = [
  { eyebrow: 'For AI coding agents', title: 'IstmX Skills', description: 'Give your agent the context to build with IstmX.', href: 'https://istmx.dpdns.org/', icon: IconSparkles, colors: ['#f0b65d', '#ff7d75', '#c279ff'] },
  { eyebrow: 'For your next interface', title: 'IstmX UI', description: 'Explore thoughtful components, ready to make your own.', href: 'https://ui.istmx.xyz/', icon: IconTools, colors: ['#43e7c1', '#6b8cff', '#c279ff'] },
]

/** Renders the under-construction landing page and its two resource links. */
export function ComingSoon() {
  return (
    <main className="landing-shell">
      <div className="ambient ambient-one" aria-hidden="true" />
      <div className="ambient ambient-two" aria-hidden="true" />
      <div className="blueprint-grid" aria-hidden="true" />
      <header className="site-header">
        <a className="brand-lockup" href="#top" aria-label="IstmX Interfaces home"><span className="brand-mark" aria-hidden="true"><IconCode size={19} stroke={1.8} /></span><span>IstmX <span className="brand-light">Interfaces</span></span></a>
        <span className="status-pill"><span className="status-dot" /> In the making</span>
      </header>

      <section className="hero" id="top" aria-labelledby="hero-title">
        <div className="hero-copy">
          <div className="eyebrow"><span className="eyebrow-line" /> A little patience, a lot of building</div>
          <h1 id="hero-title">Good things<br />are <span className="headline-accent">taking shape.</span></h1>
          <p className="hero-description">IstmX Interfaces is under construction. We’re building source-first tools for the people shaping what comes next.</p>
          <div className="construction-note"><span className="note-icon"><IconSparkles size={17} stroke={1.8} /></span><span>Our next chapter is being written in code.</span></div>
        </div>
        <div className="orbit-art" aria-hidden="true">
          <div className="orbit orbit-outer"><span className="orbit-node node-top" /><span className="orbit-node node-bottom" /></div>
          <div className="orbit orbit-middle"><span className="orbit-node node-right" /></div>
          <div className="orbit-core"><span className="core-cross">✳</span></div>
          <span className="art-label label-top">BUILD / 001</span>
          <span className="art-label label-bottom">IN PROGRESS <span className="label-dash" /></span>
        </div>
      </section>

      <section className="links-section" aria-labelledby="links-title">
        <div className="links-heading"><div><p className="section-kicker">While we build</p><h2 id="links-title">There’s more to explore.</h2></div><p className="section-aside">A couple of places to start.</p></div>
        <div className="destination-grid">
          {destinations.map(({ eyebrow, title, description, href, icon: Icon, colors }) => (
            <GlowCard key={title} className="destination-glow" colors={colors} durationSec={8} surfaceClassName="destination-surface">
              <a className="destination-link" href={href} target="_blank" rel="noreferrer">
                <span className="destination-topline"><span className="destination-icon"><Icon size={19} stroke={1.8} /></span><IconArrowUpRight className="destination-arrow" size={19} stroke={1.7} /></span>
                <span className="destination-eyebrow">{eyebrow}</span><span className="destination-title">{title}</span><span className="destination-description">{description}</span>
              </a>
            </GlowCard>
          ))}
        </div>
      </section>

    </main>
  )
}
