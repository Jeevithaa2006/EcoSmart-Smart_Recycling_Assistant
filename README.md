# ♻️ EcoSmart: Smart Recycling Assistant

**An AI-powered waste management platform for smarter waste segregation, recycling and environmental sustainability.**

## 1. Project Title and Description

**EcoSmart: Smart Recycling Assistant** is an AI-powered web application designed to make waste management smarter, easier and more efficient across Dakshina Kannada, Karnataka.

The platform uses Google Gemini AI to identify waste materials from uploaded images and classify them into four categories: recyclable, reusable, biodegradable and hazardous.

It provides personalized recycling recommendations, safe-disposal instructions, an AI-powered recycling chatbot, pickup booking, recycling centre locations, virtual waste monitoring and interactive analytics.

EcoSmart connects citizens with municipality officers through a unified digital platform, encouraging responsible waste disposal and promoting a cleaner environment.

## 2. Problem Statement

Improper waste disposal and incorrect waste segregation contribute to environmental pollution and health risks.

Citizens often struggle to identify different waste materials and understand how to recycle, reuse or safely dispose of them.

Municipalities also face challenges in monitoring waste collection, managing pickup requests and tracking waste processing activities.

EcoSmart addresses these challenges through AI-based waste identification, intelligent recycling recommendations, digital waste monitoring, pickup management and data-driven analytics.

## 3. Target Users

| User | How They Benefit |
|---|---|
| Households and Individuals | Identify waste and learn the correct disposal methods. |
| Students and Campus Residents | Develop responsible waste segregation and recycling habits. |
| Apartment Complexes and Housing Societies | Organize waste pickup requests and monitor collection activities. |
| Municipality Officers | Manage pickup requests, collection workers and waste processing. |
| Schools and NGOs | Promote recycling awareness and environmental sustainability. |

**Geographical Coverage:** 12 towns in Dakshina Kannada, Karnataka.

Mangaluru, Surathkal, Mulki, Moodbidri, Bantwal, Puttur, Belthangady, Sullia, Ullal, Uppinangady, Kadaba and Subramanya.

## 4. Existing Solutions

| Solution | What It Does | Limitations |
|---|---|---|
| Recycle Coach | Provides recycling guides and collection information. | Does not combine all the AI-based waste identification and municipality management features offered by EcoSmart. |
| Bin-e | Uses AI-powered smart bins for automatic waste identification and sorting. | Requires specialized physical smart-bin hardware. |

## 5. Proposed Solution and Innovation

EcoSmart combines AI-powered waste identification, recycling assistance and municipal waste management into a single software-based platform.

### Key Innovations

1. **Photo-to-Action:** Identifies waste from uploaded images and provides personalized recycling, reuse, composting or disposal instructions.

2. **Digital Twin Waste Monitoring:** Maintains virtual waste-category counts and tracks waste movement using citizen scan records and municipality collection updates without requiring physical sensors.

3. **Hazard Awareness:** Identifies hazardous materials such as batteries, electronic waste, chemicals and broken glass, providing appropriate safety instructions.

4. **Personalized GenAI Assistant:** Answers recycling-related questions and can use the citizen's saved recycling records to provide relevant suggestions.

5. **Waste Analytics:** Displays waste statistics, category-wise records, collection progress and environmental impact estimates.

6. **Citizen–Municipality Connection:** Connects citizens and municipality officers through pickup booking, collection assignments and waste-status tracking.

## 6. Implemented Features

### A. Citizen Module

- **User Registration and Login:** Secure account creation and login for citizens.
- **AI Waste Scanner:** Upload a waste image and identify its material using Google Gemini AI.
- **Automatic Waste Classification:** Classifies waste into recyclable, reusable, biodegradable and hazardous categories.
- **Smart Recycling Recommendations:** Provides preparation instructions, recycling tips and reuse or safe-disposal suggestions.
- **Hazardous Waste Alerts:** Provides special handling guidance for hazardous materials, including broken glass.
- **Pickup Booking:** Schedule waste collection by selecting the category, item, address and preferred pickup time.
- **Pickup Tracking:** Track pickup request status, assigned collection worker and collection date.
- **Recycling Centre Map:** Explore recycling and waste-disposal facilities across supported towns.
- **Scan History:** View previously scanned waste items and their classification status.
- **Environmental Impact Tracking:** View estimated CO₂ savings, water savings and waste weight.
- **Community Challenges:** Complete recycling challenges and claim reward points.
- **Rewards and Badges:** Earn points and achievements through responsible waste management.
- **Leaderboard:** Compare recycling contributions with other citizens.
- **AI Recycling Chatbot:** Ask questions and receive practical recycling guidance.
- **Email Notifications:** Receive registration codes, password-reset codes and waste collection notifications.

### B. Municipality Module

- **Municipality Officer Registration:** Registration using an email verification code.
- **Municipality Dashboard:** View waste statistics and collection progress.
- **Waste Scan Monitoring:** View citizen waste records and their current processing status.
- **Pickup Management:** View, approve, assign or reject pickup requests.
- **Worker Assignment:** Assign collection workers and collection dates.
- **Waste Lifecycle Management:** Update waste status through collection, processing and completion.
- **Collection Notifications:** Send email notifications to citizens after successful collection.
- **Recycling Centre Management:** Add and remove recycling facilities with their locations and accepted waste categories.
- **Town-wise Analytics:** Monitor waste records and collection statistics for the assigned town.

## 7. Technology Stack

| Layer | Technology | Purpose |
|---|---|---|
| Frontend | HTML5 | Structure of the web application. |
| Styling | CSS3 | Responsive interface and visual design. |
| Client-side Logic | JavaScript | User interactions and frontend functionality. |
| Backend | Node.js | Server-side application logic. |
| Backend Framework | Express.js | REST API development and request handling. |
| Database | SQLite | Stores users, scans, pickup requests, recycling centres and rewards. |
| AI Waste Detection | Google Gemini API | Image-based waste identification and classification. |
| Generative AI | Google Gemini API | Recycling chatbot and personalized assistance. |
| Email Service | Brevo API | Registration, password-reset and collection emails. |
| Security | Node.js Crypto | Password hashing, session tokens and verification codes. |
| Version Control | Git and GitHub | Source code management and collaboration. |
| Deployment | Render | Hosting the live web application. |

## 8. System Architecture

The EcoSmart architecture connects the citizen and municipality interfaces with the Node.js and Express backend.

The backend communicates with the SQLite database, Google Gemini AI service and Brevo email service to process requests and deliver results.

### Architectural Flow Diagram

![EcoSmart System Architecture](images/architecture.png)

## 9. Deployment

EcoSmart is deployed using Render and is accessible through the following link:



🌐 https://ecosmart-smart-recycling-assistant.onrender.com




## 10. Team Members

| S.No. | Name | GitHub |
|---|---|---|
| 1 | Jeevitha | https://github.com/Jeevithaa2006 |
| 2 | G K Deeksha | https://github.com/deeksha0208 |
| 3 | Janani N | https://github.com/jananigowda18 |
| 4 | Saakshi | https://github.com/kottarysaakshi-lgtm |

---

**EcoSmart – Turning Waste into Responsibility, One Scan at a Time. ♻️**
