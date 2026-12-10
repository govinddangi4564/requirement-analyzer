function passesLuhn(digits) {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

const RULES = [
  {
    type: "private_key",
    label: "Private cryptographic key",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED_PRIVATE_KEY]",
  },
  {
    type: "api_key",
    label: "API key / secret token",
    regex: /\b(?:sk-[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g,
    replacement: "[REDACTED_API_KEY]",
  },
  {
    type: "jwt",
    label: "JWT bearer token",
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: "[REDACTED_JWT]",
  },
  {
    type: "password_assignment",
    label: "Hardcoded password / secret",
    regex: /\b(password|passwd|api_secret|client_secret|secret_key)\s*[:=]\s*["']?([^\s"',;]{4,})["']?/gi,
    replacement: "$1=[REDACTED_SECRET]",
  },
  {
    type: "ssn",
    label: "US SSN-like number",
    regex: /\b\d{3}-\d{2}-\d{4}\b/g,
    replacement: "[REDACTED_SSN]",
  },
];

export function scanAndRedactPII(text = "") {
  const input = String(text || "");
  const findings = [];
  let redacted = input;

  for (const rule of RULES) {
    const matches = redacted.match(rule.regex);
    if (matches && matches.length > 0) {
      findings.push({ type: rule.type, label: rule.label, count: matches.length });
      redacted = redacted.replace(rule.regex, rule.replacement);
    }
  }

  // Luhn-validated payment card numbers (13-19 digits, optionally grouped by space or hyphen)
  let cardCount = 0;
  redacted = redacted.replace(/\b(?:\d[ -]*?){13,19}\b/g, (match) => {
    const digits = match.replace(/[^\d]/g, "");
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
      cardCount += 1;
      return "[REDACTED_CARD]";
    }
    return match;
  });
  if (cardCount > 0) {
    findings.push({ type: "payment_card", label: "Payment card number", count: cardCount });
  }

  return {
    hasSensitiveData: findings.length > 0,
    findings,
    redactedText: redacted,
  };
}
