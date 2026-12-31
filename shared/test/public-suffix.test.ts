import { describe, expect, it } from "vitest";
import suffixJson from "../../data/public-suffix.json";
import {
  classifySite,
  isRegistrableDomain,
  publicSuffix,
  registrableDomain,
  registrableDomainOf,
} from "../src/index";

describe("public suffix list (ADR-0043)", () => {
  it("finds the registrable domain under one- and multi-label suffixes", () => {
    expect(registrableDomainOf("blog.example.com")).toBe("example.com");
    expect(registrableDomainOf("a.b.shop.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomainOf("www.example.com.au")).toBe("example.com.au");
    expect(registrableDomainOf("news.example.ac.jp")).toBe("example.ac.jp");
    expect(registrableDomainOf("www.example.k12.ak.us")).toBe("example.k12.ak.us");
    expect(registrableDomainOf("shop.example.unknowntld")).toBe("example.unknowntld");
    // Suffixes the old 41-entry table missed.
    expect(registrableDomainOf("www.example.gob.mx")).toBe("example.gob.mx");
    expect(registrableDomainOf("www.example.org.za")).toBe("example.org.za");
  });

  it("handles wildcard and exception rules", () => {
    expect(publicSuffix("foo.bar.ck")).toBe("bar.ck");
    expect(registrableDomainOf("foo.bar.ck")).toBe("foo.bar.ck");
    expect(publicSuffix("www.ck")).toBe("ck");
    expect(registrableDomainOf("a.www.ck")).toBe("www.ck");
  });

  it("returns null for a bare public suffix or a single label", () => {
    expect(registrableDomainOf("co.uk")).toBeNull();
    expect(registrableDomainOf("com")).toBeNull();
    expect(registrableDomain("co.uk")).toBe("co.uk");
    expect(classifySite("co.uk")).toBeNull();
  });

  it("keeps private-section hosting platforms as one site each (no free subdomain farming)", () => {
    expect(registrableDomainOf("anything.github.io")).toBe("github.io");
    expect(registrableDomainOf("random123.blogspot.com")).toBe("blogspot.com");
    expect(registrableDomainOf("x.vercel.app")).toBe("vercel.app");
    const rules = (suffixJson as { rules: Record<string, string> }).rules;
    expect(rules.io?.split(",")).not.toContain("github");
  });

  it("stores only ICANN rules, compactly", () => {
    const rules = (suffixJson as { rules: Record<string, string> }).rules;
    expect(rules.uk?.split(",")).toContain("co");
    expect(JSON.stringify(suffixJson).length).toBeLessThan(40_000);
  });

  it("accepts exactly a lowercase registrable domain", () => {
    for (const good of [
      "example.com",
      "example.co.uk",
      "my-site.org",
      "xn--bcher-kva.de",
      "a1.io",
      "example.xn--p1ai",
    ]) {
      expect(isRegistrableDomain(good), good).toBe(true);
    }
    for (const bad of [
      "www.example.com",
      "Example.com",
      "example.com.",
      " example.com",
      "co.uk",
      "com",
      "localhost",
      "-bad.com",
      "bad-.com",
      "ex ample.com",
      "example..com",
      "192.168.0.1",
      "example.123",
      `${"a".repeat(64)}.com`,
      "example.c0m",
      "",
      null,
      42,
    ]) {
      expect(isRegistrableDomain(bad), String(bad)).toBe(false);
    }
  });
});
