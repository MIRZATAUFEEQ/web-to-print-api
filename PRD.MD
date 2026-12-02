§ 0 0 · P R O D U C T R E Q U I R E M E N T S · 2 0 2 6 E D I T I O N 

D I G I T A L H E R O E S . C O . I N 



P R O D U C T R E Q U I R E M E N T S D O C U M E N T · S A M P L E A S S I G N M E N T Digital Heroes PRD _(Level 2)_ 

A custom web-to-print platform brief for full-stack development trainees. _Edition 2026_ 

Six print divisions, one owned platform. This document is the single source of truth for what you are asked to design, build, and ship during the selection process. 



I S S U E D F O R S E L E C T I O N P R O C E S S O N L Y 



V E R S I O N 1 . 0 · M A R C H 2 0 2 6 

§ 0 1 · C O N T E N T S 



§ 0 1 · C O N T E N T S 

## What's _inside._ 

A full read of the PRD assignment, from the brief to the build to how your submission will be judged. Sixteen sections, then a closing brief with everything you need to start. 

S E C T I O N S 

|01|Project overview What the platform is and who uses it|PG03|
|---|---|---|
|02|Core objectives The eight outcomes you must deliver|PG03|
|03|User roles Visitor, customer, administrator|PG04|
|04|Product catalogue & configuration Six divisions, parameter-driven logic|PG04|
|05|Pricing & checkout Instant calculator and order capture|PG05|
|06|Web-to-print designer Editing inside defined print areas|PG05|
|07|Print-file & variable-data engine Production output and CSV merge|PG06|
|08|Proof & version control Versioned proofs and approvals|PG06|
|09|Accounts & reorder Saved designs and one-click reorder|PG07|
|10|Customer dashboard Required customer-side modules|PG07|
|11|Production dashboard The internal job pipeline|PG08|
|12|UI / UX requirements Boutique-industrial direction|PG08|
|13|Technical requirements Stack, security, performance|PG09|
|14|Scalability considerations Building for what comes next|PG09|
|15|Mandatory deliverables What you must hand over|PG10|
|16|Evaluation & testing How your work is scored|PG10|



02 / 11 

DIGITAL HEROES 

· PRD · SAMPLE · 2026 

§ 0 1 · P R O J E C T O V E R V I E W 

§ 0 1 · T H E B R I E F 

## Project _overview._ 

# _~~01~~_ 

Build a custom web-to-print platform for a multi-division print business. Customers configure, design, proof, and order print products online; staff run every job from quote to production in one place. 

PRD is a subscription-free, transactional web-to-print platform for a print house running six divisions under one roof: labels & stickers, race & event numbers, MTB boards, stamps, trophies, and laser-cut work. It must feel like a modern, Shopify-grade storefront, but do real production work the moment an order lands — not stop at an artwork upload. 

Customers will be able to: 

Browse the six product ranges and see live examples of real print work. 

- Configure a product (size, material, quantity) and get an instant price. 

- Design artwork in-browser or upload finished files, then approve a proof. 

Pay, track the order, and reorder in one click from saved designs. 6 2 1 PRODUCT DIVISIONS USER JOURNEYS OWNED PLATFORM _02_ 

§ 0 2 · C O R E O B J E C T I V E S 

#### Core _objectives._ 

|Pricing engine|Instant per-unit pricing by product, size and quantity, with automatic volume<br>discounts.|
|---|---|
|Web-to-print designer|In-browser editing constrained to printable zones, with a real-time proof<br>preview.|
|Flexible product logic|Parameter-driven products — dynamic sizing, not one SKU per dimension.|
|Print-file output|Automated high-resolution, production-ready files generated per order.|
|Accounts & reorder|Customer accounts with order history, saved designs and one-click reorder.|
|Production dashboard|An internal console to run every job through a clear pipeline.|
|Outstanding UI/UX|A confident, modern interface that does not look like a generic print store.|



03 / 11 

DIGITAL HEROES 

· PRD · SAMPLE · 2026 

§ 0 3 · U S E R R O L E S 

§ 0 3 · W H O U S E S I T 

## User _roles._ 

# _~~03~~_ 

Three roles share one backend. Define permissions clearly — what each role can see and do is part of the assessment. 

##### Public visitor 

- View the platform and product 

- ranges 

- Browse the live work gallery 

- Use the instant price 

- calculator 

- Initiate signup / first order 

##### Registered customer 

- Manage profile & settings 

- Configure, design & order 

- products 

- Approve proofs / request 

- changes 

- View order history & reorder 

##### Administrator 

   - Manage users & orders 

   - Run the production pipeline 

   - Download print-ready files 

   - Manage products & templates Access reports & analytics 

- Save and reuse past designs 

# _<u>04</u>_ 

§ 0 4 · P R O D U C T C A T A L O G U E & C O N F I G U R A T I O N 

#### A catalogue _without bloat._ 

A small, clean front-end catalogue powered by flexible logic, so the range can grow 

without flooding the admin with near-duplicate SKUs. 

T H E S I X D I V I S I O N S 

LABELS & STICKERS RACE & EVENT NUMBERS MTB BOARDS STAMPS LASER-CUT WORK 

TROPHIES 

C O N F I G U R A T I O N R U L E S 

- Parameter-driven products. A single product models many variants — do not create one SKU per size. 

- Dynamic sizing. Size, material, orientation and quantity are configured, not pre-listed. 

- Per-placeholder fitting rules. Shrink-to-fit, tracking, and min/max font size so content always fits the print area. 

Why it matters. 

One flexible product replaces dozens of near-duplicate SKUs, cutting catalogue bloat and admin overhead in equal measure. 

04 / 11 

DIGITAL HEROES 

· PRD · SAMPLE · 2026 

§ 0 5 · P R I C I N G & C H E C K O U T 

§ 0 5 · M O N E Y I N 

## Pricing & _checkout._ 

# _~~05~~_ 

Transactional, not subscription. The platform earns per order, priced live by an instant calculator — no quote forms, no waiting. 

|Pricing engine|Live per-unit pricing by product, size and quantity. Price updates instantly as<br>options change.|
|---|---|
|Volume discounts|Applied automatically from a defined quantity floor (e.g. from 100 units).|
|Tax|VAT-inclusive totals shown at a glance; final price confirmed at checkout with no<br>surprises.|
|Gateway|Stripe or an equivalent PCI-compliant provider via an integrated checkout.|
|Order capture|Payment and full order data written to the structured backend against the customer<br>account.|
|Accounting-ready|Order records structured for clean export to accounting Xero-ready data shape).<br>|
|No subscription tax.<br>Revenue is per order. D<br>|o not build a recurring-billing model — build a clean, fast, per-order checkout instead.<br>  <br>_~~06~~_|



§ 0 6 · W E B - T O - P R I N T D E S I G N E R 

#### Design inside _the lines._ 

The designer lets customers build artwork in-browser, but only inside producible zones, so nothing unprintable reaches the production floor. 

- Template-driven editing. Add and edit text, choose fonts and sizes, set colours, upload logos, and reposition, resize or rotate elements. 

- Print-area constraints. Editing is locked to defined print areas; unprintable artwork cannot be created. 

- Real-time proof preview. Artwork is shown in position — what is approved matches what is printed. 

- Upload path. Customers may upload finished artwork instead PDF, SVG, AI, PNG. 

- Saved designs. Approved artwork is stored against the account for fast repeat ordering. 

05 / 11 

DIGITAL HEROES 

· PRD · SAMPLE · 2026 

§ 0 7 · P R I N T - F I L E & V A R I A B L E D A T A 

§ 0 7 · W H E R E I T E A R N S I T S K E E P 

## The print-file _engine._ 

# _~~07~~_ 

This is the part that separates a real web-to-print platform from a generic store: turning an approved design into a file a printer can actually run. 

P R O D U C T I O N O U T P U T 

- Automated print-ready files. Per-order high-resolution PDF and PNG, with defined bleed and resolution per product type. 

- CSV variable-data merge. Server-side processing generates one artwork file per row for race numbers and bulk jobs — no manual tweaking. 

- Per-placeholder fitting. Shrink-to-fit, horizontal tracking and min/max font size so variable content always fits. 

S T R U C T U R E B Y D E F A U L T 

Outputs follow a predictable naming convention and are grouped in order-based directories: 

ff thehe customer'sustomer'ser'sr's'ss _08_ 

OrderID_ProductType_Date_Output 

Server-side where it counts. 

Print-file generation and CSV merge must run on the server, keeping heavy processing off thehe customer'sustomer'ser'sr's'ss device and consistent across every order. 

§ 0 8 · P R O O F & V E R S I O N C O N T R O L 

#### Versioning that _holds up._ 

Every proof revision is logged, so there is never a question of which file the customer actually approved. 

- Versioned proofs. Each revision is stored as v1, v2 ... against the order. 

- Approval logs. Record who approved which version and when. 

- Change requests. Customers can request revisions before approving the final proof. 

- Approval gate. Print-ready files unlock only once a proof is approved. 

06 / 11 

DIGITAL HEROES 

· PRD · SAMPLE · 2026 

§ 0 9 · A C C O U N T S & R E O R D E R 

§ 0 9 · T H E C O N N E C T I V E T I S S U E 

## Accounts & _reorder._ 

# _~~09~~_ 

Customer accounts that remember everything turn a repeat job into a single click and keep proofs retrievable against the account. 

- Authentication. Secure login and registration. 

- Order history. Every past order, its status and its files, accessible to the customer. 

- Saved proofs & designs. Approved artwork stored for reuse. 

- One-click reorder. Re-place a previous order from saved artwork without redesigning. 

§ 1 0 · C U S T O M E R D A S H B O A R D 

#### The customer _view._ 

atetee _10_ 

The signed-in customer dashboard must include all of the following modules. 

- ✓ Account & profile status 

   - ✓ Active proofs and their version statetee 

   - ✓ One-click reorder of past jobs 

- ✓ Order history with current status 

- ✓ Score / configuration of saved designs ✓ Downloadable invoices / receipts 

Note: the customer never sees production files or other customers' data. Keep the customer view 

and the admin view strictly separated by role. 

07 / 11 

DIGITAL HEROES 

· PRD · SAMPLE · 2026 

§ 1 1 · P R O D U C T I O N D A S H B O A R D 

§ 1 1 · O N E Q U E U E , Q U O T E T O D O N E 

## Production _dashboard._ 

_~~11~~_ 

The internal console is a single source of truth. Every order arrives with its artwork and configuration attached, and moves through a clear pipeline. 

T H E P I P E L I N E 

QUOTE ORDER 

ARTWORK PROOF PRODUCTION COMPLETED 

R E Q U I R E D C A P A B I L I T I E S 

01 Searchable job database. Filter by status, customer, date and product type. 

02 Ready-for-production indicators. Every order shows whether files are unlocked. 

03 Download production files. Pull high-resolution PDFs and per-row CSV artwork from the order record. 

- 04 Advance the pipeline. Move jobs through each stage with status updates. 

05 Reports & analytics. Totals for orders, revenue and product-family throughput. 

- 06 Archive. Completed work is retained for fast retrieval on repeat and event orders. 

_12_ 

§ 1 2 · U I / U X R E Q U I R E M E N T S 

#### Boutique _industrial._ 

Clean, technical and fast — warm enough for makers and small businesses. It must not look like a generic, templated print store. 

Feel Required surfaces A confident accent colour driving every call to action, A product hub of equal-weight tiles as navigation, a on a neutral base. Geometric headings, a body face live instant-price calculator, and a gallery of real work built for dense specs on a phone. organised by product family. 

Direction in one line: mobile-first, motion-enhanced, fast. Subtle transitions and microinteractions — capable and modern without shouting over the products. 

08 / 11 

DIGITAL HEROES 

· PRD · SAMPLE · 2026 

§ 1 3 · T E C H N I C A L R E Q U I R E M E N T S 

§ 1 3 · U N D E R T H E H O O D Technical _requirements._ 

_~~13~~_ 

A modern, transferable stack with nothing exotic. Heavy work runs server-side. The reference stack below is recommended; equivalents are acceptable if justified. 

R E C O M M E N D E D S T A C K 

Frontend NEXT.JS REACT TAILWIND Backend NODE.JS SUPABASE SERVER APIS Storage & integrations CLOUD STORAGE PAYMENT GATEWAY XERO-READY 

N O N - N E G O T I A B L E 

- Mobile-first, fully responsive across mobile and desktop. 

- Fast performance — optimised assets, minimal blocking resources. 

- Secure authentication — JWT or session-based, HTTPS enforced. 

- Email notifications — order updates, proof status, completion alerts. 

- Server-side file generation for print files and CSV merge. 

§ 1 4 · S C A L A B I L I T Y C O N S I D E R A T I O N S 

#### Built to _grow._ 

_14_ 

- Architecture must support adding new product divisions and template groups without rework. 

- Data structures extensible toward corporate / multi-account ordering. 

- Codebase structured to support a future mobile-app version. 

- An accounting-integration path (full Xero API) ready to switch on later. 

09 / 11 

DIGITAL HEROES 

· PRD · SAMPLE · 2026 

- § 1 5 · M A N D A T O R Y D E L I V E R A B L E S 

- § 1 5 · W H A T Y O U H A N D O V E R 

## Mandatory _deliverables._ 

# _~~15~~_ 

|Live website|A fully deployed, publicly accessible URL.|
|---|---|
|Customer panel|Test credentials; signup / login / configure / design / proof / dashboard all<br>functional.|
|Admin panel|Admin credentials; user management, production pipeline, file download, reports.|
|Database|Backend connected (e.g. Supabase) with a proper, documented schema.|
|Source code|Clean, structured, well-commented codebase.|



D E P L O Y M E N T C O N S T R A I N T S 

- Deploy to a new Vercel account — not a personal or existing one. 

Use a new Supabase project — not a personal or existing one. Environment variables must be properly configured and never committed. 1 6 · E V A L U A T I O N & T E S T I N G How it's _scored. 16_ 

§ 1 6 · E V A L U A T I O N & T E S T I N G 

#### How it's _scored._ 

|Requirements<br>interpretation|How accurately requirements are translated into working features.|
|---|---|
|System design|Quality of architecture decisions and data modelling.|
|UI/UX creativity|Originality, polish and engagement of the interface.|
|Data handling|Accuracy of pricing, file output and order logic.|
|Scalability thinking|Extensibility of the codebase and data structures.|
|Problem-solving|How ambiguous requirements are identified and resolved.|



T E S T I N G C H E C K L I S T 

- ✓ Signup & login 

- ✓ Product configuration & live pricing 

- ✓ Volume-discount calculation 

- ✓ Designer — print-area constraints 

- ✓ Proof versioning & approval gate 

- ✓ Print-file & CSV merge output 

- ✓ Reorder flow 

- ✓ Admin pipeline & file download 

- ✓ Responsive on mobile & desktop 

- ✓ Error handling & edge cases 

10 / 11 

DIGITAL HEROES 

· PRD · SAMPLE · 2026 

§ F I N · S T A R T B U I L D I N G 

D I G I T A L H E R O E S . C O . I N 

### Build the _platform._ 

This brief is your single source of truth. Where it is silent, make a reasonable decision, document it, and be ready to defend it — identifying and resolving ambiguity is part of what we are assessing. 

D O C U M E N T PRD  Sample V E R S I O N 1.0 · March 2026 

W E B S I T E digitalheroes.co.in 



P U R P O S E Trainee selection assignment 

A U D I E N C E Full-stack development trainees 

S U B M I S S I O N S hr@digitalheroes.co.in 





© 2 0 2 6 D I G I T A L H E R O E S · P R D S A M P L E V 1 . 0 

