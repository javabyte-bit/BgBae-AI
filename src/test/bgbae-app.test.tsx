import { describe, expect, it } from "vitest";

import {
  detectImageSignature,
  formatBytes,
  MAX_UPLOAD_BYTES,
  sanitizeDownloadFilename,
  validateImageFileMeta,
} from "@/lib/image-validation";
import { FALLBACK_PLANS, formatPlanPrice } from "@/lib/plans-data";

describe("BgBae AI image validation", () => {
  it("accepts JPG, JPEG, PNG, and WebP files under 10 MB", () => {
    expect(validateImageFileMeta({ name: "shoe.jpg", size: 200_000, type: "image/jpeg" }).ok).toBe(
      true,
    );
    expect(validateImageFileMeta({ name: "photo.jpeg", size: 500_000, type: "image/jpg" }).ok).toBe(
      true,
    );
    expect(validateImageFileMeta({ name: "cut.png", size: 1_200_000, type: "image/png" }).ok).toBe(
      true,
    );
    expect(
      validateImageFileMeta({ name: "product.webp", size: 800_000, type: "image/webp" }).ok,
    ).toBe(true);
  });

  it("rejects empty files, unsupported types, and files over 10 MB", () => {
    const empty = validateImageFileMeta({ name: "a.png", size: 0, type: "image/png" });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.code).toBe("EMPTY_FILE");

    const badType = validateImageFileMeta({
      name: "script.svg",
      size: 1024,
      type: "image/svg+xml",
    });
    expect(badType.ok).toBe(false);
    if (!badType.ok) expect(badType.code).toBe("INVALID_TYPE");

    const tooLarge = validateImageFileMeta({
      name: "huge.png",
      size: MAX_UPLOAD_BYTES + 1,
      type: "image/png",
    });
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.code).toBe("FILE_TOO_LARGE");
  });

  it("detects PNG, JPEG, and WebP magic byte signatures and rejects spoofs", () => {
    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpgHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const webpHeader = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
    ]);
    const fakeHeader = new Uint8Array([0x3c, 0x73, 0x76, 0x67, 0x20, 0, 0, 0, 0, 0, 0, 0]);

    expect(detectImageSignature(pngHeader)).toBe("image/png");
    expect(detectImageSignature(jpgHeader)).toBe("image/jpeg");
    expect(detectImageSignature(webpHeader)).toBe("image/webp");
    expect(detectImageSignature(fakeHeader)).toBeNull();
  });

  it("sanitizes download filenames and formats byte sizes", () => {
    expect(sanitizeDownloadFilename("My Sneaker Photo!! (1).jpg")).toBe(
      "My-Sneaker-Photo-1-no-bg.png",
    );
    expect(sanitizeDownloadFilename("...png")).toBe("bgbae-image-no-bg.png");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.00 MB");
  });
});

describe("BgBae AI pricing helpers", () => {
  it("formats Free and INR plan prices cleanly", () => {
    expect(formatPlanPrice(0, "INR")).toBe("Free");
    expect(formatPlanPrice(49900, "INR")).toContain("499");
    expect(FALLBACK_PLANS.some((p) => p.slug === "free")).toBe(true);
    expect(FALLBACK_PLANS.some((p) => p.slug === "pro")).toBe(true);
    expect(FALLBACK_PLANS.some((p) => p.slug === "business")).toBe(true);
    expect(FALLBACK_PLANS.some((p) => p.billingInterval === "one_time")).toBe(true);
  });
});
