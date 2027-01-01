// Energy costs on buttons are drawn as pips after the label, never as
// bracketed text (onboarding-v2 §9). The aria-label keeps the plain cost.

export function withCost(button: HTMLButtonElement, cost: number): HTMLButtonElement {
  const pips = document.createElement("span");
  pips.className = "cost-pips";
  pips.setAttribute("aria-hidden", "true");
  for (let i = 0; i < cost; i++) {
    const pip = document.createElement("span");
    pip.className = "pip is-full";
    pips.append(pip);
  }
  button.append(pips);
  button.setAttribute("aria-label", `${button.textContent ?? ""}, costs ${cost} energy`);
  button.classList.add("has-cost");
  return button;
}
