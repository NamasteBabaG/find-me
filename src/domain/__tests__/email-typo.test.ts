import { describe, expect, it } from "vitest";
import { emailTypoSuggestion } from "../email-typo";

describe("email typo suggestion", () => {
  it.each([
    ["parent@gmail.comb", "parent@gmail.com"],
    ["parent@gmail.con", "parent@gmail.com"],
    ["parent@gmail.co", "parent@gmail.com"],
    ["parent@gmail.co.il", "parent@gmail.com"],
    ["parent@gmial.com", "parent@gmail.com"],
    ["parent@gmai.com", "parent@gmail.com"],
    ["parent@gnail.com", "parent@gmail.com"],
    ["Parent.Name@GMAIL.COMB", "Parent.Name@gmail.com"],
    ["parent@hotmial.com", "parent@hotmail.com"],
    ["parent@hotmail.con", "parent@hotmail.com"],
    ["parent@yaho.com", "parent@yahoo.com"],
    ["parent@outlok.com", "parent@outlook.com"],
    ["parent@icloud.co", "parent@icloud.com"],
    ["parent@walla.co.i", "parent@walla.co.il"],
    ["parent@family-business.con", "parent@family-business.com"],
    // A slip in the name keeps the parent's own country ending when that domain is real.
    ["parent@hotmial.co.il", "parent@hotmail.co.il"],
    ["parent@hotmail.co.i", "parent@hotmail.co.il"],
    ["parent@yaho.co.uk", "parent@yahoo.co.uk"],
    ["parent@gmial.con", "parent@gmail.com"],
  ])("stops %s and offers %s", (typed, meant) => {
    expect(emailTypoSuggestion(typed)).toBe(meant);
  });

  it.each([
    "parent@gmail.com", "parent@googlemail.com", "parent@hotmail.co.il", "parent@walla.co.il", "parent@walla.com",
    "parent@email.com", "parent@ymail.com", "parent@mail.com", "parent@live.com", "parent@me.com", "parent@bezeqint.net",
    "parent@family-business.co.il", "parent@company.co", "parent@school.org.il", "parent@wella.co.il", "parent@ail.com",
    "not-an-email", "@gmail.comb", "",
  ])("leaves %s alone", (typed) => {
    expect(emailTypoSuggestion(typed)).toBeNull();
  });

  // 2026-12-14: a parent at yahoo.co.jp was offered yahoo.com and could not pay with their own address;
  // taking the offer would have sent the game's link to a stranger's mailbox.
  it.each([
    "parent@yahoo.co.jp", "parent@yahoo.fr", "parent@yahoo.com.au", "parent@hotmail.de", "parent@hotmail.it",
    "parent@outlook.fr", "parent@outlook.de",
  ])("leaves a provider's real country domain %s alone", (typed) => {
    expect(emailTypoSuggestion(typed)).toBeNull();
  });

  it.each(["parent@mail.ru", "parent@mail.de", "parent@email.cz", "parent@cloud.com"])(
    "never turns another real mail domain %s into a big provider", (typed) => {
      expect(emailTypoSuggestion(typed)).toBeNull();
    },
  );
});
