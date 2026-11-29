# Work Experience Bullet Pool (Sample)

This file contains an expanded set of bullet points for each work experience role.
During resume tailoring, the AI will SELECT and SYNTHESIZE bullets from this pool
to produce the target bullet count (matching the base resume), optimized for the JD.

> **Note:** The bullet count per role in the base resume is the TARGET count.
> Bullets in this file can be combined, reordered, or partially used — the AI should
> never invent new metrics or claims not represented here.

> **This is a placeholder sample.** Company names and exact figures below are
> fictional/rounded. Replace this file's content with your own work history, or
> put your real content in a gitignored `workexperience.local.md` — the
> tailoring pipeline prefers that file when it exists (see `tailoring.py`).

---

## Company A (Early-Stage AI Startup) — Founding AI Engineer | Remote, US | 2025 – Present

> **Base resume bullet count: 5** — Pass 2 must produce exactly 5 bullets from this pool.

- **Infrastructure & Cost Optimization:** Migrated vector storage to a unified managed database, reducing monthly infrastructure costs by roughly 85% while maintaining sub-1s retrieval latency across hundreds of thousands of documents.
- **Cloud Infrastructure Migration:** Evaluated several vector-database options on latency, cost, and operational overhead before selecting one unified vector + document store, eliminating two separate managed services.
- **End-to-End Product Ownership:** Built a conversational AI chatbot from prototype through MVP to production, combining RAG with tool-calling across several data sources into an agentic assistant serving roughly 1,000 active users.
- **Agentic Tool Integration:** Architected a tool-calling layer exposing several external API integrations to an LLM agent, enabling dynamic data source selection and chaining per user query.
- **Advanced RAG Orchestration:** Upgraded the RAG pipeline into a multi-stage retrieval system (orchestration graph, MMR, re-ranking), improving answer relevance by roughly a third on a RAG evaluation benchmark while maintaining sub-2s end-to-end response time.
- **Workflow Design:** Designed a stateful agent graph with conditional routing between retrieval, reranking, and answer synthesis nodes, enabling fine-grained control over multi-step query workflows.
- **Evaluation Framework:** Implemented an automated evaluation suite to benchmark retrieval quality metrics (context recall, faithfulness, answer relevance) across pipeline iterations, making improvement measurable and reproducible.
- **Semantic Data Engineering:** Rebuilt the document processing pipeline using semantic chunking, improving chunk coherence and reducing irrelevant chunk retrieval compared to the previous fixed-size splitting approach.
- **Chunking Strategy Research:** Benchmarked fixed-size, sliding-window, and semantic chunking strategies on a large document sample; semantic chunking reduced retrieval noise while improving passage boundary alignment.
- **Asynchronous Pipeline Scaling:** Scaled document ingestion to handle concurrent batch processing using async I/O, parallelizing previously serial batch ingestion; added rate limiting that cut ingestion failure rates substantially.
- **Technical Leadership:** Built CI/CD pipelines for automated testing and deployment, reducing manual release effort. Introduced PR review standards adopted across the engineering team during the MVP-to-production transition.
- **CI/CD & DevOps:** Configured CI workflows for linting, unit tests, and container image builds triggered on PR open; containerized the backend for cloud deployment.
- **Backend Architecture:** Designed and deployed an async backend on a managed cloud runtime, supporting streaming chat responses and integration with a mobile client.
- **Mobile Backend Integration:** Built REST and streaming endpoints enabling real-time responses to a mobile client, handling connection lifecycle and graceful error recovery.
- **Data Pipeline Observability:** Added structured logging and per-request trace IDs across ingestion and query pipelines, enabling root-cause analysis of retrieval failures without reproducing them locally.

---

## Company B (Academic Research Institution) — AI/ML Engineer (Part-time) | Remote, US | 2025 – Present

> **Base resume bullet count: 6** — Pass 2 must produce exactly 6 bullets from this pool.

- **Clinical ML Architecture:** Engineered a clinical classification system on tens of thousands of real patient records, substantially improving cross-validated accuracy by transitioning from a transformer-based model to a gradient-boosted tree model with explainability support.
- **Model Selection & Iteration:** Benchmarked several model families on a large patient-record dataset; the gradient-boosted approach with guided feature selection clearly outperformed the baseline.
- **Feature Engineering:** Engineered dozens of clinical features from raw chart data including interaction terms, ordinal encodings for risk categories, and explainability-derived feature importance rankings to guide iterative model refinement.
- **Algorithmic Error Analysis:** Conducted targeted error analysis on misclassified clinical edge cases, using learning curves to diagnose under/overfitting and expert-in-the-loop review with domain faculty to validate model corrections.
- **Expert-in-the-Loop Validation:** Facilitated recurring model review sessions with domain faculty, translating explainability outputs into clinical language to validate edge case predictions and incorporate domain corrections.
- **Web Application Development:** Deployed a web application serving real-time risk predictions with explainability visualizations, enabling clinicians to compare individual patient profiles against a large historical dataset.
- **Clinician-Facing Tool:** Built an interactive dashboard with patient-level explainability charts, risk score distributions, and cohort comparison views, designed through iterative feedback sessions with the domain team.
- **End-to-End LLM Pipeline:** Engineered an end-to-end LLM pipeline orchestrating structured generation, risk classification, output validation, and class balancing for synthetic records, combining rule-based guardrails with diversity-aware selection and bounded recovery logic.
- **LLM Guardrail System:** Architected a hybrid LLM and rule-based guardrail system using schema and target-risk checks, protected-field preservation, diversity-aware case selection, and bounded retry/fallback logic to reject invalid outputs and cap API usage.
- **Testing & Benchmarking Framework:** Built an automated testing and benchmarking framework with dozens of passing unit and integration tests, dependency-injected model calls, transactional rollback, and structured audit logs for reproducible comparison across methods.
- **Visibility and Cross-Functional Leadership:** Coordinated with a small cross-functional research team to align model outputs with domain standards and built tracking dashboards to guide iterative model improvements.
- **Compliance Engineering:** Designed a de-identification pipeline that masked many identifying field types across the dataset before model ingestion, supporting relevant data-handling compliance requirements.

---

## Company C (Digital Media Company) — Data Science Intern | 2022 – 2023

> **Base resume bullet count: 2** — Pass 2 must produce exactly 2 bullets from this pool.

- **Behavioral Analytics:** Applied K-Means clustering to tens of thousands of engagement logs to create behavioral segments, informing content targeting decisions for the content and marketing teams.
- **Audience Segmentation:** Clustered a large set of user engagement events into several behavioral segments using K-Means, informing content scheduling and format decisions for the marketing team.
- **Dashboard Automation:** Built dashboards connected to a cloud data warehouse, replacing weekly manual reports with real-time engagement views accessible to the content and marketing teams.
- **SEO & NLP Analysis:** Built automated SEO analysis tools using keyword extraction and topic modeling to identify content gap clusters, surfacing opportunities later tied to a meaningful organic traffic increase over the following months.
- **NLP-Driven SEO:** Applied topic modeling to a large set of published articles to surface content gap clusters; mapped gaps to high-volume keyword opportunities, contributing to a meaningful organic traffic increase.
- **Reporting Automation:** Replaced manual weekly SEO reporting with an automated pipeline, cutting reporting effort substantially and enabling same-day data availability.
- **A/B Content Experimentation:** Designed and tracked A/B content experiments across headline variants and format types, using chi-square significance testing to surface statistically valid performance differences.
