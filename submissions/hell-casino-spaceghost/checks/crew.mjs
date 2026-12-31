import assert from "node:assert/strict";

// Use the same route as the passenger directory. More than one crew
// member can have the same first name on different parts of the ship.
export async function meet(page, area, name) {
  await page.locator("#directory").click();
  if (!(await page.locator("#crewDestination").isVisible()))
    await page.locator("#crewDirectory summary").click();
  const which = await page
    .locator("#crewDestination option")
    .evaluateAll((opts, area) => opts.find(o => o.textContent.startsWith(area + " · "))?.value, area);
  assert(which, area);
  await page.locator("#crewDestination").selectOption(which);
  await page.locator("#crewRoute").click();
  await page.getByRole("button", { name: "Talk to " + name + " · H", exact: true })
    .waitFor({ timeout: 65000 });
}
