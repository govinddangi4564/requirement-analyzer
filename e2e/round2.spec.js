import { expect, test } from "@playwright/test";

test("E2E Round 2 core journeys: auth, new project, change request, edit/export, assistant, and client share approval", async ({
  page,
}) => {
  const email = `e2e-${Date.now()}@acme.test`;
  const password = "Password123";

  // 1. Register & Login
  await page.goto("/register");
  await page.getByLabel("Full name").fill("E2E Admin");
  await page.getByLabel("Workspace / organization name").fill("Acme E2E Studio");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create workspace & sign in" }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText("Is this an existing project or a new project?")).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);

  // 2. New project intake flow (with budget + source)
  await page.getByRole("button", { name: /New project/i }).click();
  await page.getByLabel("Project name *").fill("Customer Portal E2E");
  await page.getByLabel("Client name").fill("Acme Corp");
  await page.getByLabel("Budget amount *").fill("800000");
  await page.getByRole("button", { name: /Continue to requirements/i }).click();

  await page
    .getByLabel("Client conversation or requirement notes")
    .fill("Build a customer portal with role-based login and live reporting.");
  await page.getByRole("button", { name: "Create project brief" }).click();

  await expect(page).toHaveURL(/\/projects\/[a-f0-9]+\?tab=brief/i);
  const projectUrl = new URL(page.url());
  const projectPath = projectUrl.pathname;

  await expect(page.getByText("Frontend work completed in 6 days")).toBeVisible();
  await expect(page.getByText("Customer Portal & Login")).toBeVisible();

  // 3. Existing project change-request flow
  await page.getByRole("link", { name: "New Intake" }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole("button", { name: /Existing project/i }).click();
  await page.getByLabel("Select project").selectOption({ index: 1 });
  await expect(page.getByText("Previous project context")).toBeVisible();

  await page
    .getByLabel("What feature or change do you want?")
    .fill("Add Slack invoice alert notifications when invoices are exported.");
  await page.getByRole("button", { name: "Run change-request analysis" }).click();

  await expect(page).toHaveURL(new RegExp(`${projectPath}\\?tab=brief`));
  await expect(page.getByText("Slack Invoice Alerts")).toBeVisible();

  // 4. Edit brief (creates v3) and verify exports (MD, PDF, DOCX, CSV)
  await page.getByRole("button", { name: "Edit brief" }).click();
  await page
    .getByLabel("Executive summary")
    .fill("Manually refined executive summary for client review v3.");
  await page.getByRole("button", { name: "Save as new version" }).click();

  await expect(page.getByText("Manually refined executive summary for client review v3.")).toBeVisible();

  const mdHref = await page.getByRole("link", { name: "MD", exact: true }).getAttribute("href");
  const pdfHref = await page.getByRole("link", { name: "PDF", exact: true }).getAttribute("href");
  const docxHref = await page.getByRole("link", { name: "DOCX", exact: true }).getAttribute("href");
  const csvHref = await page.getByRole("link", { name: "CSV", exact: true }).getAttribute("href");

  for (const href of [mdHref, pdfHref, docxHref, csvHref]) {
    const res = await page.request.get(href);
    expect(res.status()).toBe(200);
    const body = await res.body();
    expect(body.length).toBeGreaterThan(20);
  }

  // 5. Ask the brief assistant (grounded citation + out-of-brief clarification prompt)
  await page.getByRole("button", { name: "Ask the brief" }).click();
  const askInput = page.getByLabel("Ask a question about this project brief");
  await askInput.fill("What is the primary objective?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByRole("button", { name: /Source: Primary Objective/i })).toBeVisible();

  await askInput.fill("What color is the CEO rocket?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByText("That detail is not stated in the current project brief.")).toBeVisible();
  await expect(page.getByRole("button", { name: "+ Add as clarification" })).toBeVisible();

  // 6. Share link & client approval
  await page.getByRole("button", { name: "Share with client" }).click();
  await page.getByRole("button", { name: "Generate share link" }).click();
  const shareUrlText = (await page.locator(".share-created-box span").textContent()).trim();
  const sharePath = new URL(shareUrlText).pathname;

  await page.getByRole("tab", { name: /Approvals/i }).click();
  await page.getByRole("button", { name: /Submit v3 for client review/i }).click();
  await expect(page.getByText(/submitted/i).first()).toBeVisible();

  // Open public share link cleanly in client view (same page or incognito context)
  const publicContext = await page.context().browser().newContext();
  const clientPage = await publicContext.newPage();
  await clientPage.goto(`http://127.0.0.1:4173${sharePath}`);
  await expect(clientPage.getByText("approval record only, not a legal e-signature")).toBeVisible();

  // Answer open clarification through public share link
  await clientPage.getByLabel("Your name").fill("Riya Patel");
  await clientPage.getByPlaceholder("Type your response...").first().fill("Use Razorpay gateway");
  await clientPage.getByRole("button", { name: "Submit answer" }).first().click();
  await expect(clientPage.getByText("Use Razorpay gateway")).toBeVisible();

  // Approve brief via client link
  await clientPage.getByLabel("Your full name").fill("Alex Morgan");
  await clientPage.getByLabel("Your email").fill("alex@client.com");
  await clientPage.getByLabel("Comments (optional)").fill("Approved scope v3.");
  await clientPage.getByRole("button", { name: "Approve brief" }).click();
  await expect(clientPage.getByText(/Recorded\s+approved\s+by\s+Alex Morgan/i)).toBeVisible();
  await publicContext.close();

  // Verify immutable baseline lock shows in Approvals tab back in workspace
  await page.reload();
  await page.getByRole("tab", { name: /Approvals/i }).click();
  await expect(page.getByText(/Approval state:\s*approved/i)).toBeVisible();
  await expect(page.getByText(/Baseline version:\s*v3/i)).toBeVisible();
});
