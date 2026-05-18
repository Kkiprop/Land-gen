import type { NextApiRequest, NextApiResponse } from 'next';
import { promises as fs } from 'fs';
import path from 'path';

import { createAdminContent, type AdminLandingPageContent } from '../../../../lib/content';
import {
  isReactViteBlockOutput,
  syncReactViteGeneratedSite,
  type GeneratedReactViteArtifacts,
  type GeneratedSectionArtifact,
} from '../../../../lib/generated-site';
import {
  type GeneratedSiteDesignPlan,
  type GeneratedSiteMeta,
  type GeneratedSitePlanningBrief,
  getAdminCookieName,
} from '../../../../lib/site-admin';
import {
  getAuthenticatedSiteAdminFromCookies,
  getMainUserCookieValueFromCookieHeader,
} from '../../../../lib/site-admin-users';

const GENERATED_ROOT = path.join(process.cwd(), 'generated');

interface SiteAiRequestBody {
  prompt?: string;
  draftContent?: unknown;
}

type EditableSiteSectionId = keyof AdminLandingPageContent;

const SECTION_ALIAS_MAP: Array<{ section: EditableSiteSectionId; aliases: string[] }> = [
  { section: 'nav', aliases: ['navigation', 'nav', 'navbar', 'header', 'top bar'] },
  { section: 'hero', aliases: ['hero', 'hero section', 'headline section'] },
  { section: 'about', aliases: ['about', 'about us', 'about section'] },
  { section: 'services', aliases: ['services', 'service cards', 'service section'] },
  { section: 'howItWorks', aliases: ['how it works', 'how we work', 'process', 'steps'] },
  { section: 'team', aliases: ['team', 'staff', 'founders', 'team section'] },
  { section: 'stats', aliases: ['stats', 'statistics', 'metrics', 'numbers'] },
  { section: 'logos', aliases: ['logos', 'logo strip', 'trusted by', 'partners'] },
  { section: 'testimonials', aliases: ['testimonials', 'reviews', 'social proof'] },
  { section: 'portfolio', aliases: ['portfolio', 'projects', 'case studies', 'work section'] },
  { section: 'pricing', aliases: ['pricing', 'plans', 'packages', 'rates'] },
  { section: 'faq', aliases: ['faq', 'questions', 'frequently asked questions'] },
  { section: 'primaryCta', aliases: ['primary cta', 'cta', 'call to action', 'conversion section'] },
  { section: 'contactForm', aliases: ['contact form', 'message form', 'lead form', 'send us a message'] },
  { section: 'contactInfo', aliases: ['contact info', 'contact details', 'contact section', 'address', 'phone', 'email'] },
  { section: 'footer', aliases: ['footer', 'bottom section'] },
];

function escapeRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesAlias(text: string, alias: string) {
  const normalized = alias.trim().toLowerCase();
  if (!normalized) return false;

  const pattern = normalized
    .split(/\s+/)
    .map((part) => escapeRegex(part))
    .join('\\s+');

  return new RegExp(`(^|[^a-z0-9])${pattern}($|[^a-z0-9])`, 'i').test(text);
}

function detectTargetSections(instruction: string): EditableSiteSectionId[] {
  const normalizedInstruction = instruction.toLowerCase();
  const targets: EditableSiteSectionId[] = [];

  for (const candidate of SECTION_ALIAS_MAP) {
    if (candidate.aliases.some((alias) => matchesAlias(normalizedInstruction, alias))) {
      targets.push(candidate.section);
    }
  }

  return Array.from(new Set(targets));
}

function buildTargetSectionsNote(targetSections: EditableSiteSectionId[]) {
  if (targetSections.length === 0) {
    return 'No explicit section names were detected, so apply the instruction conservatively across the site.';
  }

  return `Only these sections may be meaningfully edited: ${targetSections.join(', ')}. Keep all other sections unchanged.`;
}

function mergeTargetSections(
  baseContent: AdminLandingPageContent,
  updatedContent: AdminLandingPageContent,
  targetSections: EditableSiteSectionId[]
) {
  if (targetSections.length === 0) {
    return updatedContent;
  }

  const merged = createAdminContent(baseContent);

  const applySectionUpdate = <K extends EditableSiteSectionId>(section: K) => {
    merged[section] = updatedContent[section];
  };

  for (const section of targetSections) {
    applySectionUpdate(section);
  }

  return merged;
}

const EDITABLE_BLOCK_SECTIONS = [
  { section: 'hero', componentName: 'HeroSection' },
  { section: 'about', componentName: 'AboutSection' },
  { section: 'services', componentName: 'ServicesSection' },
  { section: 'howItWorks', componentName: 'HowItWorksSection' },
  { section: 'team', componentName: 'TeamSection' },
  { section: 'stats', componentName: 'StatsSection' },
  { section: 'logos', componentName: 'LogosSection' },
  { section: 'testimonials', componentName: 'TestimonialsSection' },
  { section: 'portfolio', componentName: 'PortfolioSection' },
  { section: 'pricing', componentName: 'PricingSection' },
  { section: 'faq', componentName: 'FaqSection' },
  { section: 'primaryCta', componentName: 'PrimaryCtaSection' },
  { section: 'contact', componentName: 'ContactSection' },
] as const;

function parseCookies(header: string) {
  return Object.fromEntries(
    header
      .split(';')
      .map((cookie) => cookie.trim())
      .filter(Boolean)
      .map((cookie) => {
        const [key, ...rest] = cookie.split('=');
        return [key, rest.join('=')];
      })
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanGeminiText(text: string) {
  return text.replace(/^```[a-zA-Z]*\n/, '').replace(/```\s*$/g, '').trim();
}

function extractJsonObject(text: string) {
  const cleaned = cleanGeminiText(text);
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');

  if (start === -1 || end === -1 || end <= start) {
    throw new Error('No JSON object returned from Gemini');
  }

  return cleaned.slice(start, end + 1);
}

function parseGeminiJson(text: string) {
  const extracted = extractJsonObject(text);

  try {
    return JSON.parse(extracted);
  } catch {
    return JSON.parse(extracted.replace(/,\s*([}\]])/g, '$1'));
  }
}

async function callGeminiText(prompt: string) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('Gemini key missing');
  }

  const model = process.env.GEMINI_MODEL || 'models/gemini-2.0-flash';
  const apiBase = process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com';
  const url = `${apiBase}/v1beta/${model}:generateContent?key=${apiKey}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [{ text: prompt }],
        },
      ],
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    console.error('Gemini site-ai error', response.status, body);
    throw new Error('Gemini API error');
  }

  const data = (await response.json()) as any;
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text as string | undefined;
  if (!text) {
    throw new Error('No content from Gemini');
  }

  return cleanGeminiText(text);
}

async function callGeminiJson(prompt: string) {
  const raw = await callGeminiText(prompt);

  try {
    return parseGeminiJson(raw);
  } catch {
    const repaired = await callGeminiText(`You repair malformed JSON for a site editing pipeline.
Return only one valid JSON object.
Preserve the original structure and wording as much as possible.
Do not add commentary or markdown fences.

Malformed JSON:
${raw}`);

    return parseGeminiJson(repaired);
  }
}

function normalizeGeneratedComponentSource(source: string) {
  return cleanGeminiText(source)
    .replace(/^```[a-zA-Z]*\s*/i, '')
    .replace(/```\s*$/g, '')
    .trim();
}

let babelStandalonePromise: Promise<any> | null = null;

async function loadBabelStandalone() {
  if (!babelStandalonePromise) {
    const importAtRuntime = new Function('specifier', 'return import(specifier);') as (
      specifier: string
    ) => Promise<any>;

    babelStandalonePromise = importAtRuntime('@babel/standalone').then(
      (module) => module.default || module
    );
  }

  return babelStandalonePromise;
}

async function getGeneratedComponentSyntaxFailure(source: string) {
  const normalized = normalizeGeneratedComponentSource(source);
  const Babel = await loadBabelStandalone();

  try {
    Babel.transform(normalized, {
      presets: [['typescript', { isTSX: true, allExtensions: true }], 'react'],
      filename: 'LandingPage.tsx',
    });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Unable to parse generated JSX.';
  }
}

async function repairEditedComponent(
  code: string,
  syntaxFailure: string,
  instruction: string
) {
  return normalizeGeneratedComponentSource(
    await callGeminiText(`You fix syntax and minor structural issues in an edited TSX landing page.
Return only the corrected complete LandingPage.tsx source.
Preserve the intended site-wide change.
Do not add explanations or markdown fences.

Requested site update:
${instruction}

Compiler failure:
${syntaxFailure}

Broken source:
${code}`)
  );
}

async function ensureAuthorized(req: NextApiRequest, siteId: string) {
  const metaPath = path.join(GENERATED_ROOT, siteId, 'meta.json');
  const rawMeta = await fs.readFile(metaPath, 'utf8');
  const meta = JSON.parse(rawMeta) as GeneratedSiteMeta;
  const cookies = parseCookies(req.headers.cookie || '');
  const cookieValue = cookies[getAdminCookieName(siteId)];
  const admin = await getAuthenticatedSiteAdminFromCookies(
    siteId,
    cookieValue,
    getMainUserCookieValueFromCookieHeader(req.headers.cookie || '')
  );

  return {
    meta,
    allowed: Boolean(admin && (admin.role === 'admin' || admin.role === 'editor')),
  };
}

async function listWorkspaceUiComponents() {
  try {
    const uiDir = path.join(process.cwd(), 'ui');
    const entries = await fs.readdir(uiDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && /\.(jsx|tsx)$/.test(entry.name))
      .map((entry) => entry.name.replace(/\.(jsx|tsx)$/i, ''))
      .sort((left, right) => left.localeCompare(right));
  } catch {
    return [] as string[];
  }
}

function buildPlanningBriefNote(planningBrief?: GeneratedSitePlanningBrief) {
  if (!planningBrief) {
    return 'No explicit planning brief was stored for this site.';
  }

  const contentLines = (planningBrief.contentPlan.sections || [])
    .map(
      (section) =>
        `- ${section.section}: objective=${section.objective}; keyMessages=${section.keyMessages.join(' | ') || 'n/a'}; proof=${section.proofPoints.join(' | ') || 'n/a'}; ctas=${section.ctas.join(' | ') || 'n/a'}`
    )
    .join('\n');

  const layoutLines = (planningBrief.layoutPlan.sections || [])
    .map(
      (section) =>
        `- ${section.section}: layout=${section.layoutPattern}; images=${section.imageCount}; cards=${section.cardCount}; primaryCtas=${section.primaryCtas}; notes=${section.notes}`
    )
    .join('\n');

  return [
    `Business summary: ${planningBrief.businessLandscape.businessSummary}`,
    `Industry landscape: ${planningBrief.businessLandscape.industryLandscape}`,
    `Audience signals: ${planningBrief.businessLandscape.audienceSignals.join(', ') || 'n/a'}`,
    `Differentiation: ${planningBrief.businessLandscape.differentiation.join(', ') || 'n/a'}`,
    `Conversion goals: ${planningBrief.businessLandscape.conversionGoals.join(', ') || 'n/a'}`,
    `Requested sections: ${planningBrief.businessLandscape.requestedSections.join(', ') || 'n/a'}`,
    `Content plan summary: ${planningBrief.contentPlan.summary}`,
    contentLines ? `Content plan sections:\n${contentLines}` : '',
    `Layout plan summary: ${planningBrief.layoutPlan.summary}`,
    `Visual hierarchy: ${planningBrief.layoutPlan.visualHierarchy}`,
    `Image strategy: ${planningBrief.layoutPlan.imageStrategy}`,
    layoutLines ? `Layout plan sections:\n${layoutLines}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function buildUiInventoryNote(uiComponentInventory: string[]) {
  if (!uiComponentInventory.length) {
    return 'No workspace UI component inventory was available.';
  }

  return uiComponentInventory.join(', ');
}

function buildPlanningMarkdown(
  planningBrief: GeneratedSitePlanningBrief,
  designPlan: GeneratedSiteDesignPlan | undefined,
  uiComponentInventory: string[]
) {
  return [
    '# Generation Planning',
    '',
    '## Business Landscape',
    `Summary: ${planningBrief.businessLandscape.businessSummary}`,
    `Industry landscape: ${planningBrief.businessLandscape.industryLandscape}`,
    `Audience signals: ${planningBrief.businessLandscape.audienceSignals.join(' | ') || 'n/a'}`,
    `Differentiation: ${planningBrief.businessLandscape.differentiation.join(' | ') || 'n/a'}`,
    `Conversion goals: ${planningBrief.businessLandscape.conversionGoals.join(' | ') || 'n/a'}`,
    `Requested sections: ${planningBrief.businessLandscape.requestedSections.join(', ') || 'n/a'}`,
    '',
    '## Content Plan',
    planningBrief.contentPlan.summary,
    ...planningBrief.contentPlan.sections.flatMap((section) => [
      '',
      `### ${section.section}`,
      `Objective: ${section.objective}`,
      `Key messages: ${section.keyMessages.join(' | ') || 'n/a'}`,
      `Proof points: ${section.proofPoints.join(' | ') || 'n/a'}`,
      `CTAs: ${section.ctas.join(' | ') || 'n/a'}`,
    ]),
    '',
    '## Layout Plan',
    planningBrief.layoutPlan.summary,
    `Visual hierarchy: ${planningBrief.layoutPlan.visualHierarchy}`,
    `Image strategy: ${planningBrief.layoutPlan.imageStrategy}`,
    ...planningBrief.layoutPlan.sections.map(
      (section) =>
        `- ${section.section}: layout=${section.layoutPattern}; images=${section.imageCount}; cards=${section.cardCount}; primaryCtas=${section.primaryCtas}; notes=${section.notes}`
    ),
    '',
    '## Design Plan',
    designPlan ? `Summary: ${designPlan.summary}` : 'No explicit design plan was stored for this site.',
    designPlan ? `Visual direction: ${designPlan.visualDirection}` : '',
    designPlan ? `Layout direction: ${designPlan.layoutDirection}` : '',
    designPlan ? `Hybrid strategy: ${designPlan.hybridStrategy}` : '',
    designPlan ? `Section order: ${(designPlan.sectionOrder || []).join(', ') || 'n/a'}` : '',
    '',
    '## UI Inventory',
    buildUiInventoryNote(uiComponentInventory),
    '',
  ].filter(Boolean).join('\n');
}

async function readExistingReactViteArtifacts(siteDir: string): Promise<GeneratedReactViteArtifacts | undefined> {
  const sections: GeneratedSectionArtifact[] = [];

  for (const entry of EDITABLE_BLOCK_SECTIONS) {
    const filePath = path.join(siteDir, 'src', 'components', 'sections', `${entry.componentName}.tsx`);
    try {
      const source = await fs.readFile(filePath, 'utf8');
      sections.push({
        section: entry.section,
        componentName: entry.componentName,
        source,
      });
    } catch {
      // Ignore missing artifacts and fall back to generated defaults if nothing is available.
    }
  }

  return sections.length > 0 ? { sections } : undefined;
}

function buildSitePlanningPrompt(args: {
  sitePrompt?: string;
  instruction: string;
  fullDraftContent: AdminLandingPageContent;
  meta: GeneratedSiteMeta;
  uiComponentInventory: string[];
  targetSections: EditableSiteSectionId[];
}) {
  const { sitePrompt, instruction, fullDraftContent, meta, uiComponentInventory, targetSections } = args;

  return `You are replanning an existing generated landing page after a user edit request.
Return ONLY valid JSON. No markdown fences. No commentary.

Follow these steps before you answer:
1. Planning: Understand the business, the audience, and the industry landscape from the original prompt and the current site.
2. List sections requested: Identify the sections named in the user instruction and treat them as the primary targets.
3. Plan the content for each affected section so the messaging does not become generic.
4. Plan the layout changes implied by the request, including image usage, card counts, and CTA placement.
5. Inspect the available UI components and use them only as pattern references.

Return JSON with this exact shape:
{
  "businessLandscape": {
    "businessSummary": string,
    "industryLandscape": string,
    "audienceSignals": string[],
    "differentiation": string[],
    "conversionGoals": string[],
    "requestedSections": string[]
  },
  "contentPlan": {
    "summary": string,
    "sections": [
      {
        "section": string,
        "objective": string,
        "keyMessages": string[],
        "proofPoints": string[],
        "ctas": string[]
      }
    ]
  },
  "layoutPlan": {
    "summary": string,
    "visualHierarchy": string,
    "imageStrategy": string,
    "sections": [
      {
        "section": string,
        "layoutPattern": string,
        "imageCount": number,
        "cardCount": number,
        "primaryCtas": number,
        "notes": string
      }
    ]
  }
}

Rules:
- Keep the updated plan aligned with the original business context, not a new unrelated concept.
- Make the requested sections explicit in requestedSections.
- Keep unaffected sections stable unless the instruction clearly implies a wider redesign.
- Avoid generic startup phrasing and generic section plans.
- ${buildTargetSectionsNote(targetSections)}

Original generation brief:
${sitePrompt || 'No original prompt stored.'}

User instruction for the site:
${instruction}

Stored planning brief:
${buildPlanningBriefNote(meta.debug?.planningBrief)}

Stored design plan:
${buildDesignPlanNote(meta.debug?.designPlan)}

Selected section designs:
${buildSelectedSectionDesignsNote(meta)}

Stored research references:
${JSON.stringify(meta.debug?.researchReferences || [], null, 2)}

Available UI components:
${buildUiInventoryNote(uiComponentInventory)}

Current editable content model:
${JSON.stringify(fullDraftContent, null, 2)}`;
}

async function callGeminiSitePlanningBrief(args: {
  sitePrompt?: string;
  instruction: string;
  fullDraftContent: AdminLandingPageContent;
  meta: GeneratedSiteMeta;
  uiComponentInventory: string[];
  targetSections: EditableSiteSectionId[];
}) {
  const fallback = args.meta.debug?.planningBrief;

  if (!process.env.GEMINI_API_KEY) {
    return fallback;
  }

  try {
    const parsed = await callGeminiJson(buildSitePlanningPrompt(args));
    const parsedSections = Array.isArray(parsed?.contentPlan?.sections) ? parsed.contentPlan.sections : [];
    const parsedLayoutSections = Array.isArray(parsed?.layoutPlan?.sections) ? parsed.layoutPlan.sections : [];

    return {
      businessLandscape: {
        businessSummary: String(parsed?.businessLandscape?.businessSummary || fallback?.businessLandscape.businessSummary || '').trim(),
        industryLandscape: String(parsed?.businessLandscape?.industryLandscape || fallback?.businessLandscape.industryLandscape || '').trim(),
        audienceSignals: Array.isArray(parsed?.businessLandscape?.audienceSignals)
          ? parsed.businessLandscape.audienceSignals.map((value: unknown) => String(value).trim()).filter(Boolean)
          : fallback?.businessLandscape.audienceSignals || [],
        differentiation: Array.isArray(parsed?.businessLandscape?.differentiation)
          ? parsed.businessLandscape.differentiation.map((value: unknown) => String(value).trim()).filter(Boolean)
          : fallback?.businessLandscape.differentiation || [],
        conversionGoals: Array.isArray(parsed?.businessLandscape?.conversionGoals)
          ? parsed.businessLandscape.conversionGoals.map((value: unknown) => String(value).trim()).filter(Boolean)
          : fallback?.businessLandscape.conversionGoals || [],
        requestedSections: Array.isArray(parsed?.businessLandscape?.requestedSections)
          ? parsed.businessLandscape.requestedSections.map((value: unknown) => String(value).trim()).filter(Boolean)
          : fallback?.businessLandscape.requestedSections || [],
      },
      contentPlan: {
        summary: String(parsed?.contentPlan?.summary || fallback?.contentPlan.summary || '').trim(),
        sections: parsedSections.length > 0
          ? parsedSections
              .map((section: any) => ({
                section: String(section?.section || '').trim(),
                objective: String(section?.objective || '').trim(),
                keyMessages: Array.isArray(section?.keyMessages)
                  ? section.keyMessages.map((value: unknown) => String(value).trim()).filter(Boolean)
                  : [],
                proofPoints: Array.isArray(section?.proofPoints)
                  ? section.proofPoints.map((value: unknown) => String(value).trim()).filter(Boolean)
                  : [],
                ctas: Array.isArray(section?.ctas)
                  ? section.ctas.map((value: unknown) => String(value).trim()).filter(Boolean)
                  : [],
              }))
              .filter((section: { section: string }) => section.section)
          : fallback?.contentPlan.sections || [],
      },
      layoutPlan: {
        summary: String(parsed?.layoutPlan?.summary || fallback?.layoutPlan.summary || '').trim(),
        visualHierarchy: String(parsed?.layoutPlan?.visualHierarchy || fallback?.layoutPlan.visualHierarchy || '').trim(),
        imageStrategy: String(parsed?.layoutPlan?.imageStrategy || fallback?.layoutPlan.imageStrategy || '').trim(),
        sections: parsedLayoutSections.length > 0
          ? parsedLayoutSections
              .map((section: any) => ({
                section: String(section?.section || '').trim(),
                layoutPattern: String(section?.layoutPattern || '').trim(),
                imageCount: Number.isFinite(Number(section?.imageCount)) ? Number(section.imageCount) : 0,
                cardCount: Number.isFinite(Number(section?.cardCount)) ? Number(section.cardCount) : 0,
                primaryCtas: Number.isFinite(Number(section?.primaryCtas)) ? Number(section.primaryCtas) : 0,
                notes: String(section?.notes || '').trim(),
              }))
              .filter((section: { section: string }) => section.section)
          : fallback?.layoutPlan.sections || [],
      },
    } satisfies GeneratedSitePlanningBrief;
  } catch {
    return fallback;
  }
}

function buildDesignPlanNote(designPlan?: GeneratedSiteDesignPlan) {
  if (!designPlan) return 'No explicit design plan was stored for this site.';

  const blueprintLines = (designPlan.sectionBlueprints || [])
    .map(
      (blueprint) =>
        `- ${blueprint.section}: objective=${blueprint.objective}; layout=${blueprint.layout}; styling=${blueprint.styling}; mobile=${blueprint.mobile}`
    )
    .join('\n');

  return [
    `Summary: ${designPlan.summary}`,
    `Visual direction: ${designPlan.visualDirection}`,
    `Layout direction: ${designPlan.layoutDirection}`,
    `Hybrid strategy: ${designPlan.hybridStrategy}`,
    blueprintLines ? `Section blueprints:\n${blueprintLines}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function buildSelectedSectionDesignsNote(meta: GeneratedSiteMeta) {
  const selectedSectionDesigns = meta.debug?.selectedSectionDesigns || [];

  if (!selectedSectionDesigns.length) {
    return 'No section design selections were stored for this site.';
  }

  return selectedSectionDesigns
    .map(
      (selection) =>
        `- ${selection.section}: #${selection.designId} ${selection.name} (${selection.sourceFile})${selection.industryFit?.length ? ` | industry fit: ${selection.industryFit.join(', ')}` : ''}\n  Direction: ${selection.aiPrompt}`
    )
    .join('\n');
}

function buildSiteCodeEditPrompt(args: {
  sitePrompt?: string;
  instruction: string;
  currentCode: string;
  fullDraftContent: AdminLandingPageContent;
  meta: GeneratedSiteMeta;
  planningBrief?: GeneratedSitePlanningBrief;
  uiComponentInventory: string[];
  targetSections: EditableSiteSectionId[];
}) {
  const { sitePrompt, instruction, currentCode, fullDraftContent, meta, planningBrief, uiComponentInventory, targetSections } = args;

  return `You are editing an existing generated landing page component.
Return only the complete updated LandingPage.tsx source.
Do not use markdown fences.
Keep the component valid TSX.
Before writing code, internally follow these steps:
1. Planning: Understand the business, audience, and industry context.
2. List sections requested: Identify the sections named in the instruction.
3. Plan the content for each affected section.
4. Plan the layout impact, including images, cards, and CTA placement.
5. Inspect available UI components as pattern references.
6. Generate the updated code section by section.
7. Check for errors before returning the final TSX.

Modify only what is necessary to implement the requested site update.
If the user names specific sections, focus the meaningful changes there and keep unrelated sections stable.
Do not remove contact form submission semantics or content bindings.
Preserve imports, exports, helper references, and the overall page structure unless the requested update requires a small local adjustment.
${buildTargetSectionsNote(targetSections)}

Original generation brief:
${sitePrompt || 'No original prompt stored.'}

User instruction for the site:
${instruction}

Stored design plan:
${buildDesignPlanNote(meta.debug?.designPlan)}

Stored planning brief:
${buildPlanningBriefNote(planningBrief || meta.debug?.planningBrief)}

Selected section designs:
${buildSelectedSectionDesignsNote(meta)}

Stored research references:
${JSON.stringify(meta.debug?.researchReferences || [], null, 2)}

Available UI components:
${buildUiInventoryNote(uiComponentInventory)}

Current editable content model for the whole page:
${JSON.stringify(fullDraftContent, null, 2)}

Current LandingPage.tsx source:
${currentCode}`;
}

function buildSiteDataPrompt(args: {
  sitePrompt?: string;
  instruction: string;
  fullDraftContent: AdminLandingPageContent;
  meta: GeneratedSiteMeta;
  planningBrief?: GeneratedSitePlanningBrief;
  uiComponentInventory: string[];
  targetSections: EditableSiteSectionId[];
}) {
  const { sitePrompt, instruction, fullDraftContent, meta, planningBrief, uiComponentInventory, targetSections } = args;

  return `You are updating the editable content model for an existing generated landing page admin.
Return only one valid JSON object representing the full editable site content.
Keep the same overall object shape, including enabled flags and list item enabled flags when present.
Do not use markdown fences.

Before you emit the JSON, internally follow these steps:
1. Planning: Reconfirm the business and industry context.
2. List sections requested: Identify the sections named in the instruction.
3. Plan the content for each affected section before rewriting any fields.
4. Plan the layout implications so card counts, CTA counts, and image expectations stay coherent.
5. Inspect available UI components as pattern references only.
6. Generate the updated content section by section.
7. Check for schema and consistency errors.

Original generation brief:
${sitePrompt || 'No original prompt stored.'}

User instruction for the site:
${instruction}

Stored design plan:
${buildDesignPlanNote(meta.debug?.designPlan)}

Stored planning brief:
${buildPlanningBriefNote(planningBrief || meta.debug?.planningBrief)}

Selected section designs:
${buildSelectedSectionDesignsNote(meta)}

Available UI components:
${buildUiInventoryNote(uiComponentInventory)}

Current full editable content model:
${JSON.stringify(fullDraftContent, null, 2)}

Requirements:
- Respect the current content object shape.
- Only change the sections the instruction actually requires.
- Preserve enabled flags and slot arrays unless the instruction clearly asks for structural changes.
- Do not invent new top-level keys or array keys.
- Keep URLs relative or anchored where appropriate unless the current data already uses external URLs.
- If the user references sections by name, update those sections and keep unrelated sections close to their current values.
- ${buildTargetSectionsNote(targetSections)}
- Do not add code, explanations, or wrapper keys.
`;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const id = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
    if (!id) {
      res.status(400).json({ error: 'Site id is required.' });
      return;
    }

    const { allowed, meta } = await ensureAuthorized(req, id);
    if (!allowed) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const body = (typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {}) as SiteAiRequestBody;
    const instruction = typeof body.prompt === 'string' ? body.prompt.trim() : '';

    if (!instruction) {
      res.status(400).json({ error: 'Prompt is required.' });
      return;
    }

    const siteDir = path.join(GENERATED_ROOT, id);
    const componentPath = path.join(siteDir, 'LandingPage.tsx');
    const contentPath = path.join(siteDir, 'content.json');
    const useBlockOutput = isReactViteBlockOutput(meta);

    const [rawCode, rawContent] = await Promise.all([
      useBlockOutput ? Promise.resolve('') : fs.readFile(componentPath, 'utf8'),
      fs.readFile(contentPath, 'utf8'),
    ]);

    const persistedContent = JSON.parse(rawContent);
    const adminContent = createAdminContent(persistedContent);
    const fullDraftContent = isObject(body.draftContent)
      ? createAdminContent(body.draftContent)
      : adminContent;
    const targetSections = detectTargetSections(instruction);
    const uiComponentInventory = await listWorkspaceUiComponents();
    const planningBrief = await callGeminiSitePlanningBrief({
      sitePrompt: meta.prompt,
      instruction,
      fullDraftContent,
      meta,
      uiComponentInventory,
      targetSections,
    });
    const existingArtifacts = useBlockOutput ? await readExistingReactViteArtifacts(siteDir) : undefined;

    let updatedCode = rawCode;
    if (!useBlockOutput) {
      const updatedCodePrompt = buildSiteCodeEditPrompt({
        sitePrompt: meta.prompt,
        instruction,
        currentCode: rawCode,
        fullDraftContent,
        meta,
        planningBrief,
        uiComponentInventory,
        targetSections,
      });

      updatedCode = normalizeGeneratedComponentSource(await callGeminiText(updatedCodePrompt));
      let syntaxFailure = await getGeneratedComponentSyntaxFailure(updatedCode);
      if (syntaxFailure) {
        updatedCode = await repairEditedComponent(updatedCode, syntaxFailure, instruction);
        syntaxFailure = await getGeneratedComponentSyntaxFailure(updatedCode);
      }

      if (syntaxFailure) {
        res.status(500).json({ error: `Gemini returned invalid code: ${syntaxFailure}` });
        return;
      }
    }

    const updatedContentData = await callGeminiJson(
      buildSiteDataPrompt({
        sitePrompt: meta.prompt,
        instruction,
        fullDraftContent,
        meta,
        planningBrief,
        uiComponentInventory,
        targetSections,
      })
    );

    const candidateAdminContent = createAdminContent(
      isObject(updatedContentData) ? updatedContentData : fullDraftContent
    );
    const nextAdminContent = mergeTargetSections(fullDraftContent, candidateAdminContent, targetSections);
    const nextMeta: GeneratedSiteMeta = {
      ...meta,
      debug: {
        ...meta.debug,
        planningBrief: planningBrief || meta.debug?.planningBrief,
        uiComponentInventory,
        generationStages: {
          planning: Boolean(planningBrief || meta.debug?.planningBrief),
          research: Boolean(meta.debug?.generationStages?.research),
          designPlan: Boolean(meta.debug?.designPlan?.summary),
          sectionGeneration: Boolean(meta.debug?.generationStages?.sectionGeneration),
          validation: true,
        },
      },
    };
    const metaPath = path.join(siteDir, 'meta.json');
    const planningPath = path.join(siteDir, 'planning.md');

    if (useBlockOutput) {
      await Promise.all([
        fs.writeFile(contentPath, JSON.stringify(nextAdminContent, null, 2), 'utf8'),
        fs.writeFile(metaPath, JSON.stringify(nextMeta, null, 2), 'utf8'),
        planningBrief
          ? fs.writeFile(planningPath, buildPlanningMarkdown(planningBrief, nextMeta.debug?.designPlan, uiComponentInventory), 'utf8')
          : Promise.resolve(),
        syncReactViteGeneratedSite(siteDir, nextAdminContent, nextMeta, existingArtifacts),
      ]);
    } else {
      await Promise.all([
        fs.writeFile(componentPath, updatedCode, 'utf8'),
        fs.writeFile(contentPath, JSON.stringify(nextAdminContent, null, 2), 'utf8'),
        fs.writeFile(metaPath, JSON.stringify(nextMeta, null, 2), 'utf8'),
        planningBrief
          ? fs.writeFile(planningPath, buildPlanningMarkdown(planningBrief, nextMeta.debug?.designPlan, uiComponentInventory), 'utf8')
          : Promise.resolve(),
      ]);
    }

    res.status(200).json({
      ok: true,
      content: nextAdminContent,
      editedSections: targetSections,
      previewUpdatedAt: new Date().toISOString(),
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'AI site update failed' });
  }
}