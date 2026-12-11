/**
 * [INPUT]: 依赖首页文案、品牌资源、Neon Glyphs 和共享指针聚光。
 * [OUTPUT]: 提供带字形背景的匿名首页、构建拓扑和账户入口。
 * [POS]: 根路径的访客视图。演示节点和流程标签共用所选阶段。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { ArrowDown, ArrowUpRight, Box, GitBranch, Monitor, Network, Tag, Terminal, Zap } from "lucide-react";
import { useUI } from "@/components/providers";
import { PointerSpotlight } from "@/components/terminal-spotlight";
import { Link } from "@/lib/workspace";
import NeonGlyphs from "./public-home-neon-glyphs";
import styles from "./public-home.module.css";

const exampleVersion = "v2.4.0";
const glyphColors = ["#f5f5f5", "#bcbcbc", "#999999"];
const sources = ["GitHub", "GitLab", "Webhook"];
const targets = [
  { name: "macOS", architecture: "arm64", icon: Monitor },
  { name: "Windows", architecture: "x64", icon: Monitor },
  { name: "OCI", architecture: "amd64 / arm64", icon: Box },
];
const stages = [
  { id: "event", node: "trigger", icon: Zap },
  { id: "version", node: "version", icon: Tag },
  { id: "build", node: "build", icon: Terminal },
  { id: "publish", node: "publish", icon: Box },
] as const;
const factKeys = ["fact1", "fact2", "fact3"] as const;

type WorkflowSelection = {
  selected: number;
  select: (index: number) => void;
};

function Topology({ selected, select }: WorkflowSelection) {
  const { t } = useUI();

  return (
    <PointerSpotlight className={styles.topology} edgeClassName={styles.topologyEdge}>
      <div className={styles.diagramTop}>
        <span className={styles.diagramTitle}>
          <Network className={styles.mark} aria-hidden="true" /> {t("landing.topology.title")}
        </span>
        <span className={styles.demoLabel}>
          {t("landing.topology.example")} <code>{exampleVersion}</code>
        </span>
      </div>
      <div className={styles.diagram} data-stage={selected}>
        <div className={styles.diagramZones} aria-hidden="true">
          <span>{t("landing.topology.source")}</span><span>Artifactory</span><span>{t("landing.topology.target")}</span>
        </div>
        <div className={styles.diagramNodes}>
          <div className={`${styles.diagramEdge} ${styles.diagramInput}`}>
            {sources.map((source) => (
              <div key={source} className={styles.edgeNode}>
                <GitBranch className={styles.mark} aria-hidden="true" />
                <span>{source}</span>
              </div>
            ))}
          </div>
          <div className={styles.diagramCenter}>
            {stages.map(({ id, node, icon: Icon }, index) => (
              <button
                key={id}
                className={styles.graphNode}
                type="button"
                aria-pressed={selected === index}
                onClick={() => select(index)}
              >
                <Icon className={styles.mark} aria-hidden="true" />
                <span>
                  <strong>{t(`landing.topology.${node}`)}</strong>
                  {id === "version" && <small>{exampleVersion}</small>}
                </span>
              </button>
            ))}
          </div>
          <div className={`${styles.diagramEdge} ${styles.diagramOutput}`}>
            {targets.map(({ name, architecture, icon: Icon }) => (
              <div key={name} className={styles.edgeNode}>
                <Icon className={styles.mark} aria-hidden="true" />
                <span>{name}<small>{architecture}</small></span>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className={styles.diagramStatus} aria-live="polite">
        <span className={styles.signal} aria-hidden="true" />
        <span>{t(`landing.workflow.steps.${stages[selected].id}.title`)}</span>
      </div>
    </PointerSpotlight>
  );
}

function Workflow({ selected, select }: WorkflowSelection) {
  const { t } = useUI();
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const stage = stages[selected].id;
  const namespace = `landing.workflow.steps.${stage}`;
  const values = {
    event: ["GitHub Release", "release.published", exampleVersion],
    version: [exampleVersion, "8f21a6c", t("landing.workflow.draft")],
    build: targets.map(({ architecture }) => architecture),
    publish: [exampleVersion, t("landing.workflow.nativeCount"), t("landing.workflow.imageCount")],
  }[stage];

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    const last = stages.length - 1;
    const destinations: Record<string, number | undefined> = {
      ArrowLeft: (selected + last) % stages.length,
      ArrowRight: (selected + 1) % stages.length,
      Home: 0,
      End: last,
    };
    const next = destinations[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(next);
    tabs.current[next]?.focus();
  }

  return (
    <section className={styles.workflow} id="workflow" aria-labelledby="workflow-title">
      <div className={`${styles.wrap} ${styles.workflowWrap}`}>
        <div className={styles.workflowIntro}>
          <h2 id="workflow-title">
            {t("landing.workflow.titleFirst")}<br />{t("landing.workflow.titleSecond")}
          </h2>
          <p>{t("landing.workflow.intro")}</p>
        </div>
        <div className={styles.workflowDemo}>
          <div className={styles.workflowTabs} role="tablist" aria-label={t("landing.nav.workflow")} onKeyDown={handleKeys}>
            {stages.map(({ id }, index) => (
              <button
                key={id}
                id={`workflow-tab-${id}`}
                ref={(element) => { tabs.current[index] = element; }}
                role="tab"
                type="button"
                aria-selected={selected === index}
                aria-controls={`workflow-panel-${id}`}
                tabIndex={selected === index ? 0 : -1}
                onClick={() => select(index)}
              >
                {t(`landing.workflow.steps.${id}.label`)}
              </button>
            ))}
          </div>
          {stages.map(({ id }) => (
            <div
              key={id}
              className={styles.workflowPanel}
              id={`workflow-panel-${id}`}
              role="tabpanel"
              aria-labelledby={`workflow-tab-${id}`}
              tabIndex={0}
              hidden={id !== stage}
            >
              {id === stage && (
                <div className={styles.workflowCopy}>
                  <h3>{t(`${namespace}.title`)}</h3>
                  <p>{t(`${namespace}.note`)}</p>
                  <dl>
                    {factKeys.map((key, index) => (
                      <div key={key}>
                        <dt>{t(`${namespace}.${key}`)}</dt>
                        <dd>{values[index]}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Delivery() {
  const { t } = useUI();
  return (
    <section className={styles.delivery} id="delivery" aria-labelledby="delivery-title">
      <div className={`${styles.wrap} ${styles.deliveryWrap}`}>
        <header>
          <h2 id="delivery-title">
            {t("landing.delivery.titleFirst")}<br />{t("landing.delivery.titleSecond")}
          </h2>
          <a className={styles.inlineLink} href="/docs/release-delivery.html">
            {t("landing.delivery.docs")} <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        </header>
        <dl className={styles.formats}>
          <div>
            <Monitor className={styles.mark} aria-hidden="true" />
            <dt>{t("landing.delivery.native")}</dt>
            <dd>macOS · Windows · Linux</dd>
          </div>
          <div>
            <Box className={styles.mark} aria-hidden="true" />
            <dt>{t("landing.delivery.oci")}</dt>
            <dd>amd64 · arm64</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

export function PublicHome() {
  const { t } = useUI();
  const [selected, select] = useState(0);

  return (
    <div className={styles.site} id="top">
      <header className={styles.siteHeader}>
        <nav className={`${styles.wrap} ${styles.top}`} aria-label={t("landing.nav.label")}>
          <a href="#top" className={styles.brand}>
            <img src="/brand/artifactory-horizontal-white.svg" width={160} height={38} alt="Artifactory" />
          </a>
          <div className={styles.navSections}>
            <a href="#workflow">{t("landing.nav.workflow")}</a>
            <a href="#delivery">{t("landing.nav.delivery")}</a>
            <a href="/docs">{t("landing.nav.docs")} <ArrowUpRight size={14} aria-hidden="true" /></a>
          </div>
          <div className={styles.account}>
            <Link href="/login">{t("landing.nav.login")}</Link>
            <Link href="/register">
              {t("landing.nav.register")} <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          </div>
        </nav>
      </header>
      <main>
        <section className={styles.hero} aria-labelledby="hero-title">
          <NeonGlyphs
            className={styles.heroGlyphs}
            aria-hidden="true"
            colors={glyphColors}
            cellSize={26}
            depth={6}
            tilt={30}
            density={0.16}
            speed={0.23}
            sway={0.28}
            glow={0.38}
            opacity={0.72}
            flicker={0}
            aberration={0}
            scramble={0.24}
            intro={false}
            mouseInteraction={false}
            burstOnClick={false}
            dpr={1}
          />
          <div className={`${styles.wrap} ${styles.heroWrap}`}>
            <div className={styles.heroCopy}>
              <h1 id="hero-title">
                <span>{t("landing.hero.titleFirst")}</span>{" "}
                <span className={styles.titleLine}>{t("landing.hero.titleSecond")}</span>
              </h1>
              <p className={styles.heroIntro}>{t("landing.hero.intro")}</p>
              <a className={styles.inlineLink} href="#workflow">
                {t("landing.hero.explore")} <ArrowDown size={15} aria-hidden="true" />
              </a>
            </div>
            <Topology selected={selected} select={select} />
          </div>
        </section>
        <Workflow selected={selected} select={select} />
        <Delivery />
      </main>
      <footer className={`${styles.wrap} ${styles.footer}`}>
        <a href="#top" className={styles.brand}>
          <img src="/brand/artifactory-horizontal-black.svg" width={160} height={38} alt="Artifactory" />
        </a>
        <a className={styles.inlineLink} href="https://github.com/zhubby/artifactory">
          {t("landing.footer.github")} <ArrowUpRight size={15} aria-hidden="true" />
        </a>
      </footer>
    </div>
  );
}
