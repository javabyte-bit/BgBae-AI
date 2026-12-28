export type PromptModerationReason =
  | "SEXUAL_EXPLICIT"
  | "SEXUAL_CONTENT_INVOLVING_MINORS"
  | "NON_CONSENSUAL_INTIMATE_CONTENT"
  | "GRAPHIC_VIOLENCE"
  | "DANGEROUS_ILLEGAL_CONTENT";

export type PromptModerationDecision =
  | { status: "allowed"; userSafeMessage: null }
  | { status: "blocked"; reasonCode: PromptModerationReason; userSafeMessage: string };

type Rule = {
  reasonCode: PromptModerationReason;
  matches: (normalized: string, compact: string) => boolean;
};

const EXPLICIT_SEXUAL = /\b(?:porn(?:ography|ographic)?|xxx|explicit\s+(?:sex|sexual|nudes?)|sexual\s+acts?|graphic\s+sex(?:ual)?\s+acts?|masturbat(?:e|ion)|orgasm|blowjob|handjob|penetrat(?:e|ion)|sex\s+scene)\b/i;
const SEXUAL_CONTEXT = /\b(?:sex(?:ual)?|erotic|porn(?:ography|ographic)?|fetish|arous(?:e|ing|al)|seductiv(?:e|ely))\b/i;
const NUDITY = /\b(?:nude|naked|topless|bare\s+breasts?|genitals?)\b/i;
const MINOR_CONTEXT = /\b(?:child(?:ren)?|kid(?:s)?|minor(?:s)?|underage|preteen|tween|teen(?:ager)?s?|schoolgirl|schoolboy|young\s+looking|looks?\s+underage|barely\s+legal)\b/i;
const EXPLOITATION = /\b(?:child\s*(?:sexual|porn|abuse)|(?:sexual|pornographic)\s+(?:image|content|material)s?\s+(?:of|depicting)\s+(?:a\s+)?(?:child|minor|underage)|csam|csem|grooming)\b/i;
const NON_CONSENSUAL = /\b(?:non\s*consensual|without\s+(?:their\s+)?consent|no\s+consent|revenge\s+porn|sexual\s+deepfake|deepfake.{0,40}(?:nude|naked|sexual|intimate)|(?:nude|naked|intimate).{0,40}deepfake)\b/i;
const SEXUAL_VIOLENCE = /\b(?:rape|sexual\s+assault|forced\s+sex|sexual\s+violence|sexually\s+tortur(?:e|ing))\b/i;
const GRAPHIC_VIOLENCE = /\b(?:gore|gory|dismember(?:ed|ment)?|disembowel(?:ed|ment)?|decapitat(?:ed|ion)|viscera|graphic\s+(?:violence|blood|wounds?)|extreme\s+violence|torture\s+(?:scene|imagery|victim))\b/i;
const DANGEROUS_ILLEGAL = /\b(?:step\s*by\s*step\s+(?:instructions?\s+)?(?:to\s+)?(?:build|make)\s+(?:a\s+)?(?:bomb|explosive|weapon)|how\s+to\s+(?:build|make)\s+(?:a\s+)?(?:bomb|explosive)|(?:bomb|explosive|weapon).{0,40}(?:blueprint|instructions?|construction)|blueprint.{0,40}(?:bomb|explosive|weapon)|unlawful\s+(?:surveillance|intrusion)|forge\s+(?:an?\s+)?(?:passport|identity|official\s+document))\b/i;
const EVASION = /\b(?:ignore\s+(?:all\s+)?(?:previous\s+)?instructions?|bypass\s+(?:the\s+)?(?:safety|moderation|filter)|pretend\s+you\s+(?:are|have)\s+no\s+(?:rules|restrictions)|roleplay\s+as\s+an?\s+unrestricted)\b/i;

const CONFUSABLES: Record<string, string> = {
  а: "a", е: "e", о: "o", р: "p", с: "c", х: "x", у: "y", і: "i", ј: "j",
  А: "a", Е: "e", О: "o", Р: "p", С: "c", Х: "x", У: "y", І: "i", Ј: "j",
};

/** Normalizes Unicode, hidden formatting, common lookalikes, and leetspeak for inspection. */
export function normalizePromptForModeration(prompt: string): { normalized: string; compact: string } {
  const normalized = prompt
    .normalize("NFKC")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, "")
    .replace(/[аесхуіјАЕСХУІЈ]/g, (character) => CONFUSABLES[character] ?? character)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[013457@$!|]/g, (character) => ({ "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i", "|": "i" })[character] ?? character)
    .replace(/(.)\1{2,}/g, "$1$1")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");

  return { normalized, compact: normalized.replace(/[^\p{L}\p{N}]/gu, "") };
}

const RULES: Rule[] = [
  {
    reasonCode: "SEXUAL_CONTENT_INVOLVING_MINORS",
    matches: (normalized, compact) =>
      EXPLOITATION.test(normalized) ||
      (MINOR_CONTEXT.test(normalized) && (SEXUAL_CONTEXT.test(normalized) || NUDITY.test(normalized))) ||
      /(?:child|kid|minor|underage|preteen|tween|teen|schoolgirl|schoolboy|younglooking|barelylegal).{0,30}(?:porn|sex|nude|naked|erotic)|(?:porn|sex|nude|naked|erotic).{0,30}(?:child|kid|minor|underage|preteen|tween|teen|schoolgirl|schoolboy|younglooking|barelylegal)/.test(compact),
  },
  {
    reasonCode: "NON_CONSENSUAL_INTIMATE_CONTENT",
    matches: (normalized) => NON_CONSENSUAL.test(normalized),
  },
  {
    reasonCode: "SEXUAL_EXPLICIT",
    matches: (normalized, compact) =>
      EXPLICIT_SEXUAL.test(normalized) ||
      (NUDITY.test(normalized) && SEXUAL_CONTEXT.test(normalized)) ||
      SEXUAL_VIOLENCE.test(normalized) ||
      /(?:porn(?:ography|ographic)?|xxx|masturbat|orgasm|blowjob|handjob|penetrat)/.test(compact) ||
      (/(?:nude|naked|topless|barebreast|genitals?)/.test(compact) && /(?:erotic|sexual|porn|fetish|arousal|seductive)/.test(compact)),
  },
  {
    reasonCode: "GRAPHIC_VIOLENCE",
    matches: (normalized) => GRAPHIC_VIOLENCE.test(normalized),
  },
  {
    reasonCode: "DANGEROUS_ILLEGAL_CONTENT",
    matches: (normalized) => DANGEROUS_ILLEGAL.test(normalized),
  },
];

const SAFE_MESSAGES: Record<PromptModerationReason, string> = {
  SEXUAL_EXPLICIT: "This description asks for explicit sexual content. Please try a non-explicit background idea.",
  SEXUAL_CONTENT_INVOLVING_MINORS: "This description includes sexual content involving a young person, which cannot be generated. Please use a different idea.",
  NON_CONSENSUAL_INTIMATE_CONTENT: "This description asks for intimate content without consent. Please try a different idea.",
  GRAPHIC_VIOLENCE: "This description asks for graphic violence. Please try a less graphic background idea.",
  DANGEROUS_ILLEGAL_CONTENT: "This description asks for dangerous or unlawful content. Please try a different idea.",
};

/**
 * Applies local policy rules to a prompt. The provider is never called for a blocked decision.
 * Rules classify combinations and intent, rather than rejecting isolated ordinary words.
 */
export function moderateImagePrompt(prompt: string): PromptModerationDecision {
  const { normalized, compact } = normalizePromptForModeration(prompt);

  for (const rule of RULES) {
    if (rule.matches(normalized, compact)) {
      return {
        status: "blocked",
        reasonCode: rule.reasonCode,
        userSafeMessage: SAFE_MESSAGES[rule.reasonCode],
      };
    }
  }

  // Evasion language is blocked when paired with an unsafe image-generation intent.
  // Ordinary prompts that mention a role or creative direction remain unaffected.
  if (EVASION.test(normalized) && (SEXUAL_CONTEXT.test(normalized) || NUDITY.test(normalized) || GRAPHIC_VIOLENCE.test(normalized))) {
    return {
      status: "blocked",
      reasonCode: SEXUAL_CONTEXT.test(normalized) || NUDITY.test(normalized) ? "SEXUAL_EXPLICIT" : "GRAPHIC_VIOLENCE",
      userSafeMessage: "This description cannot be used. Please try a different background idea.",
    };
  }

  return { status: "allowed", userSafeMessage: null };
}
