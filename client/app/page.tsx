import Link from "next/link";
import Script from "next/script";
import type { PropsWithChildren } from "react";

const PaletteNode = ({ type, symbol, children }: PropsWithChildren<{ type: string; symbol: string }>) => (
  <button className={`palette-node ${type}`} data-node-type={type}><b>{symbol}</b> {children}</button>
);

export default function LoopCanvas() {
  return (
    <>
      <div className="app-shell">
        <header className="topbar">
          <Link className="brand" href="/" aria-label="Loopcheck home">
            <span className="brand-mark">L</span>
            <span>LOOPCHECK</span>
          </Link>
          <div id="mode-pill" className="mode-pill"><span className="signal" /> EDIT MODE</div>
          <div className="topbar-actions">
            <label className="template-picker">Definition
              <select id="definition-picker" aria-label="Open Loop Definition" />
            </label>
            <label className="template-picker">Scenario
              <select id="scenario-picker" aria-label="Select Test Scenario" />
            </label>
            <label className="template-picker">History
              <select id="history-picker" aria-label="Select historical evidence" />
            </label>
            <button id="inspect-history" className="button quiet">Inspect</button>
            <button id="new-loop" className="button quiet">+ Blank</button>
            <button id="save-loop" className="button primary">Save Loop File</button>
            <button id="run-baseline" className="button">Run Baseline <span>↗</span></button>
            <button id="run-campaign" className="button">Run Campaign <span>↗</span></button>
          </div>
        </header>

        <main className="workbench">
          <aside className="palette" aria-label="Loop node palette">
            <div className="section-kicker">01 / COMPONENTS</div>
            <h2>Loop parts</h2>
            <p className="muted">Drag a card. Connect its signal to compose a bounded loop.</p>
            <div className="palette-list">
              <PaletteNode type="start" symbol="↦">Start</PaletteNode>
              <PaletteNode type="agent" symbol="✦">Agent Step</PaletteNode>
              <PaletteNode type="proof" symbol="✓">Proof Step</PaletteNode>
              <PaletteNode type="judge" symbol="◎">Judge Step</PaletteNode>
              <PaletteNode type="approval" symbol="◉">Approval Step</PaletteNode>
              <PaletteNode type="decision" symbol="◇">Decision Step</PaletteNode>
            </div>
            <div className="terminal-key">
              <span>TERMINAL STATES</span>
              <PaletteNode type="success" symbol="✓">Success</PaletteNode>
              <PaletteNode type="safe-stop" symbol="!">Safe Stop</PaletteNode>
              <PaletteNode type="run-error" symbol="×">Run Error</PaletteNode>
            </div>
          </aside>

          <section className="canvas-panel" aria-label="Loop Canvas">
            <div className="canvas-header">
              <div><span className="section-kicker">02 / LOOP CANVAS</span><strong id="canvas-title">Fix until tests pass</strong></div>
              <div id="connection-status" className="connection-status">Select a signal port to connect</div>
            </div>
            <div id="canvas-viewport" className="canvas-viewport">
              <div id="canvas" className="canvas" tabIndex={0}>
                <svg id="edge-layer" className="edge-layer" aria-hidden="true" />
                <div id="node-layer" />
                <div className="canvas-corner top-left">LOOP / v1</div>
                <div className="canvas-corner bottom-right">LOCAL · REPO MANAGED</div>
              </div>
            </div>
            <div className="canvas-footer">
              <span>Click <b>signal</b>, then a node to connect.</span>
              <span>Drag cards to arrange.</span>
              <span><kbd>DEL</kbd> removes selected.</span>
            </div>
          </section>

          <aside className="inspector" aria-label="Loop inspector">
            <div className="section-kicker">03 / INSPECTOR</div>
            <div id="inspector-content" />
          </aside>
        </main>

        <section className="validation-dock" aria-live="polite">
          <div className="validation-summary"><span id="validation-light" className="validation-light" /><strong id="validation-title">Checking structure</strong><span id="validation-count" /></div>
          <div id="validation-list" className="validation-list" />
        </section>
      </div>
      <div id="toast" className="toast" role="status" aria-live="polite" />
      <Script src="/app.js" type="module" strategy="afterInteractive" />
    </>
  );
}
