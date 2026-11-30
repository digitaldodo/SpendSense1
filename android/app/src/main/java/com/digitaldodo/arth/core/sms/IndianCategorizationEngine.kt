package com.digitaldodo.arth.core.sms

import android.content.Context
import com.digitaldodo.arth.core.model.Category
import com.digitaldodo.arth.core.model.NecessityTier
import com.digitaldodo.arth.core.model.PaymentMode
import com.digitaldodo.arth.core.model.TransactionType
import com.digitaldodo.arth.core.network.MerchantRuleApiDto
import com.digitaldodo.arth.core.security.SecureStorage
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.double
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.security.MessageDigest
import java.text.Normalizer
import java.util.Locale
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.sqrt

data class CategorySuggestion(
    val category: Category,
    val confidence: Float,
    val method: String, // "weak_supervision" | "hybrid_ml" | "verified_merchant" | "user_correction" | "user_rule"
    val evidence: String,
    val needsConfirmation: Boolean = true
)

data class NecessitySuggestion(
    val necessity: NecessityTier,
    val confidence: Float,
    val method: String, // "user_rule" | "verified_merchant" | "ml_model" | "category_heuristic"
    val evidence: String
)

object IndianCategorizationEngine {

    private data class PatternRule(val pattern: Regex, val categoryName: String, val ruleType: String)

    private val canonicalFallbackSynonyms: Map<String, List<String>> = mapOf(
        "groceries" to listOf("groceries", "grocery", "supermarket", "food & dining", "food"),
        "food_dining" to listOf("food & dining", "food and dining", "dining", "food", "groceries"),
        "utilities" to listOf("utilities", "utility", "bills & utilities", "bills"),
        "housing_rent" to listOf("rent", "housing", "housing & rent", "maintenance"),
        "transport" to listOf("transport", "transportation", "commute", "fuel"),
        "travel" to listOf("travel", "vacation", "flights", "transport"),
        "healthcare" to listOf("healthcare", "medical & healthcare", "medical", "health"),
        "entertainment" to listOf("entertainment", "movies & streaming", "subscriptions"),
        "shopping" to listOf("shopping", "retail", "apparel"),
        "education" to listOf("education", "tuition", "courses"),
        "personal_care" to listOf("personal care", "grooming", "salon", "fitness", "shopping"),
        "emi_loan" to listOf("emis & loans", "emi & loans", "loans", "emi", "other expense", "housing"),
        "investments" to listOf("investments", "investment", "mutual funds", "other income"),
        "salary" to listOf("salary", "payroll", "wages"),
        "freelance" to listOf("freelance", "consulting", "other income"),
        "other_income" to listOf("other income", "interest", "dividend", "cashback", "gift"),
        "refund" to listOf("refund", "refunds", "reimbursement", "other income"),
        "transfer" to listOf("transfers", "transfer", "self transfer")
    )

    private val canonicalAliasToKey: Map<String, String> = mapOf(
        "groceries" to "groceries",
        "food & dining" to "food_dining",
        "utilities" to "utilities",
        "rent" to "housing_rent",
        "housing" to "housing_rent",
        "transport" to "transport",
        "travel" to "travel",
        "healthcare" to "healthcare",
        "entertainment" to "entertainment",
        "shopping" to "shopping",
        "education" to "education",
        "personal care" to "personal_care",
        "emis & loans" to "emi_loan",
        "investments" to "investments",
        "salary" to "salary",
        "freelance" to "freelance",
        "other income" to "other_income",
        "refunds" to "refund",
        "refund" to "refund",
        "transfers" to "transfer"
    )

    private val boilerplateTokens = setOf(
        "upi", "dr", "cr", "p2p", "p2m", "p2a", "imps", "neft", "rtgs", "pos", "ecom",
        "bil", "bbps", "nach", "ach", "ecs", "inft", "payment", "pay", "transfer", "trf",
        "txnid", "txn", "amount", "ref", "india", "pvt", "ltd", "hdfc", "hdfcbank", "icic",
        "icici", "sbin", "sbi", "oksbi", "okicici", "okhdfcbank", "okaxis", "axisbank", "yesb",
        "yesbank", "ybl", "axl", "ibl", "apl", "paytm", "gpay", "phonepe", "bharatpe",
        "bharat", "pe", "merchant", "enterprises", "traders", "terminal", "checkout",
        "aggregator", "payu", "mumbai", "delhi", "bangalore", "bengaluru", "chennai", "pune",
        "hyderabad", "order", "monthly", "account", "to", "from", "by", "of", "the", "and"
    )

    private val gluedCityRegex = Regex(
        "(?<=[a-z0-9.])(DELHI|MUMBAI|BANGALORE|BENGALURU|CHENNAI|HYDERABAD|PUNE|GURGAON|GURUGRAM|KOLKATA|NOIDA|JAIPUR|AHMEDABAD|INDIA)\\b"
    )
    private val ifscRoutingRegex = Regex(
        "\\b(?:[A-Z]{4,}0[A-Z0-9]{5,6}|(?:YES\\s+BANK|HDFC\\s+BANK|AXIS\\s+BANK)\\d{4,})\\b",
        RegexOption.IGNORE_CASE
    )
    private val possessiveSRegex = Regex("([a-z0-9]{2,})['’]s\\b", RegexOption.IGNORE_CASE)

    /** Strip IFSC routing codes, split glued Indian city names, and fold possessives cleanly. */
    fun preprocessIndianNarration(raw: String): String {
        val nfkc = Normalizer.normalize(raw, Normalizer.Form.NFKC)
        return nfkc
            .replace(ifscRoutingRegex, " ")
            .replace(gluedCityRegex, " $1")
            .replace(possessiveSRegex, "$1s")
    }

    private val merchantAliases = listOf(
        PatternRule(Regex("\\b(?:r\\s*s\\s*dairy|mother\\s*dairy|amul|country\\s*delight|bigbasket|blinkit|zepto|instamart|dmart|jiomart|nature'?s?\\s*basket|reliance\\s*fresh|spencer'?s|star\\s*bazaar|more\\s*supermarket|24\\s*seven|24seven|taza\\s*dudh|dudh|kirana|sabzi|ration)\\b", RegexOption.IGNORE_CASE), "Groceries", "merchant alias"),
        PatternRule(Regex("\\b(?:zomato|swiggy|dominos|mcdonalds?|starbucks|third\\s*wave\\s*coffee|chaayos|chai\\s*point|bikanervala|haldirams?|barbeque\\s*nation|eatfit|kfc|pizza\\s*hut|subway|dunkin|behrouz|faasos|burger\\s*king|barista|blue\\s*tokai)\\b", RegexOption.IGNORE_CASE), "Food & Dining", "merchant alias"),
        PatternRule(Regex("\\b(?:bescom|bses|tneb|msedcl|cesc|adani\\s*electricity|tata\\s*power|billdesk|airtel|jio\\s*(?:fiber|telecom|prepaid|postpaid|recharge)|jio(?!\\s*hotstar|hotstar)|vi|vodafone|bsnl|mahanagar\\s*gas|mgl|igl|indraprastha\\s*gas|indane\\s*lpg|act\\s*fibernet|hathway|spectranet|bwssb|water\\s*board)\\b", RegexOption.IGNORE_CASE), "Utilities", "merchant alias"),
        PatternRule(Regex("\\b(?:uber|ola|rapido|namma\\s*yatri|dmrc|bmtc|metro|hpcl|bpcl|iocl|indian\\s*oil|shell\\s*petrol|shell|fastag|nhai|park\\+|park\\s*plus)\\b", RegexOption.IGNORE_CASE), "Transport", "merchant alias"),
        PatternRule(Regex("\\b(?:irctc|indigo|interglobe|air\\s*india|vistara|akasa|makemytrip|goibibo|yatra|ixigo|airbnb|cleartrip|redbus|easemytrip|taj\\s*fort)\\b", RegexOption.IGNORE_CASE), "Travel", "merchant alias"),
        PatternRule(Regex("\\b(?:apollo|fortis|max\\s*healthcare|manipal\\s*hospital|narayana\\s*health|medplus|pharmeasy|1mg|netmeds|metropolis|thyrocare|practo|columbia\\s*asia|lal\\s*pathlabs?)\\b", RegexOption.IGNORE_CASE), "Healthcare", "merchant alias"),
        PatternRule(Regex("\\b(?:netflix|spotify|jio\\s*hotstar|jiohotstar|disney\\+?\\s*hotstar|hotstar|amazon\\s*prime|prime\\s*video|pvr|inox|bookmyshow|sonyliv|sony\\s*liv|zee5|apple\\s*music|youtube\\s*premium)\\b", RegexOption.IGNORE_CASE), "Entertainment", "merchant alias"),
        PatternRule(Regex("\\b(?:amazon|flipkart|myntra|meesho|nykaa|ajio|tata\\s*cliq|croma|reliance\\s*digital|reliance\\s*trends|max\\s*fashion|westside|pantaloons|zara|vijay\\s*sales|decathlon|ikea|lenskart|titan|tanishq|kalyan\\s*jewellers)\\b", RegexOption.IGNORE_CASE), "Shopping", "merchant alias"),
        PatternRule(Regex("\\b(?:allen\\s*career|allen|aakash|coursera|udemy|unacademy|byjus|vedantu|physics\\s*wallah|upgrad|khan\\s*academy)\\b", RegexOption.IGNORE_CASE), "Education", "merchant alias"),
        PatternRule(Regex("\\b(?:urban\\s*company|urban\\s*clap|cult\\.?fit|lakme\\s*salon|looks\\s*salon|naturals\\s*salon|jawed\\s*habib|yes\\s*madam|yesmadam|kaya\\s*clinic|kama\\s*ayurveda|forest\\s*essentials)\\b", RegexOption.IGNORE_CASE), "Personal Care", "merchant alias"),
        PatternRule(Regex("\\b(?:nobroker|no\\s*broker|mygate|adda\\s*maintenance|prestige\\s*rwa|makan\\s*kiraya|house\\s*rent|flat\\s*rent|apartment\\s*rent|rent\\s*payment|property\\s*owner|landlord)\\b", RegexOption.IGNORE_CASE), "Rent", "merchant alias"),
        PatternRule(Regex("\\b(?:bajaj\\s*finance|bajaj\\s*finserv|hdb\\s*financial|cred\\s*club|tata\\s*capital|muthoot\\s*finance|auto\\s*loan\\s*emi|home\\s*loan)\\b", RegexOption.IGNORE_CASE), "EMIs & Loans", "merchant alias"),
        PatternRule(Regex("\\b(?:groww|zerodha|kuvera|upstox|angel\\s*one|paytm\\s*money)\\b", RegexOption.IGNORE_CASE), "Investments", "merchant alias")
    )

    private val transactionContexts = listOf(
        PatternRule(Regex("\\b(?:supermarket|grocery|groceries|dudh|kirana|ration|vegetables?|fruits?)\\b", RegexOption.IGNORE_CASE), "Groceries", "transaction context"),
        PatternRule(Regex("\\b(?:restaurant|cafe|food\\s*delivery|food\\s*merchant|dining|bakery|diner|tiffin|khana)\\b", RegexOption.IGNORE_CASE), "Food & Dining", "transaction context"),
        PatternRule(Regex("\\b(?:retail|marketplace|mart|store|apparel)\\b", RegexOption.IGNORE_CASE), "Shopping", "transaction context"),
        PatternRule(Regex("\\b(?:electricity|water\\s*bill|gas\\s*bill|broadband|recharge|power\\s*bill|utility|bijli|pani)\\b", RegexOption.IGNORE_CASE), "Utilities", "transaction context"),
        PatternRule(Regex("\\b(?:rent|landlord|house\\s*rent|lease|kiraya)\\b", RegexOption.IGNORE_CASE), "Rent", "transaction context"),
        PatternRule(Regex("\\b(?:metro|petrol|fuel|toll|cab|transport|auto|fare)\\b", RegexOption.IGNORE_CASE), "Transport", "transaction context"),
        PatternRule(Regex("\\b(?:flight|hotel|ticket|railway|train)\\b", RegexOption.IGNORE_CASE), "Travel", "transaction context"),
        PatternRule(Regex("\\b(?:school|college|tuition|university|coaching|exam\\s*fee)\\b", RegexOption.IGNORE_CASE), "Education", "transaction context"),
        PatternRule(Regex("\\b(?:loan\\s*emi|ecs\\s*emi|nach\\s*emi|loan\\s*installment|loan\\s*repayment|emi\\s*repayment|home\\s*loan|car\\s*loan|auto\\s*loan|personal\\s*loan)\\b", RegexOption.IGNORE_CASE), "EMIs & Loans", "transaction context"),
        PatternRule(Regex("\\b(?:hospital|pharmacy|clinic|diagnostic|doctor|medical|lab|pathology|dawai)\\b", RegexOption.IGNORE_CASE), "Healthcare", "transaction context"),
        PatternRule(Regex("\\b(?:cinema|movie|theatre|gaming|subscription|concert|streaming)\\b", RegexOption.IGNORE_CASE), "Entertainment", "transaction context"),
        PatternRule(Regex("\\b(?:salary|payroll|stipend)\\b", RegexOption.IGNORE_CASE), "Salary", "transaction context"),
        PatternRule(Regex("\\b(?:freelance|consulting|invoice\\s*payout)\\b", RegexOption.IGNORE_CASE), "Freelance", "transaction context"),
        PatternRule(Regex("\\b(?:refund|reversal|reversed|chargeback|credited\\s*back)\\b", RegexOption.IGNORE_CASE), "Refunds", "transaction context"),
        PatternRule(Regex("\\b(?:self\\s*transfer|own\\s*account|account\\s*transfer|intra-bank)\\b", RegexOption.IGNORE_CASE), "Transfers", "transaction context"),
        PatternRule(Regex("\\b(?:interest\\s*credited|dividend|cashback\\s*credited|reward\\s*points?)\\b", RegexOption.IGNORE_CASE), "Other Income", "transaction context")
    )

    private data class NecessityPatternRule(val pattern: Regex, val necessity: NecessityTier, val reason: String)

    private val verifiedNecessityRules = listOf(
        NecessityPatternRule(Regex("\\b(?:bescom|bses|tneb|msedcl|cesc|adani\\s*electricity|tata\\s*power|electricity|water\\s*bill|mahanagar\\s*gas|igl|mgl|indane|hp\\s*gas|bharatgas|piped\\s*gas|broadband|jiofiber|act\\s*fibernet|airtel\\s*xstream|airtel\\s*postpaid|jio\\s*recharge)\\b", RegexOption.IGNORE_CASE), NecessityTier.ESSENTIAL, "Essential utility, internet, or household bill"),
        NecessityPatternRule(Regex("\\b(?:nobroker|mygate|adda\\s*maintenance|house\\s*rent|flat\\s*rent|makan\\s*kiraya|rent\\s*payment|landlord|society\\s*maintenance)\\b", RegexOption.IGNORE_CASE), NecessityTier.ESSENTIAL, "Housing rent or society maintenance"),
        NecessityPatternRule(Regex("\\b(?:bigbasket|blinkit|zepto|instamart|dmart|jiomart|mother\\s*dairy|r\\s*s\\s*dairy|amul|country\\s*delight|kirana|ration|sabzi|vegetables?|grocer(?:y|ies)|dudh|milk|atta|rice)\\b", RegexOption.IGNORE_CASE), NecessityTier.ESSENTIAL, "Core grocery, dairy, and kitchen staples"),
        NecessityPatternRule(Regex("\\b(?:apollo\\s*pharmacy|pharmeasy|1mg|tata\\s*1mg|netmeds|medplus|fortis|max\\s*healthcare|manipal|narayana\\s*health|diagnostic|thyrocare|metropolis|lal\\s*pathlabs?|hospital|clinic|doctor|medicine|dawai)\\b", RegexOption.IGNORE_CASE), NecessityTier.ESSENTIAL, "Medical, pharmacy, or healthcare care"),
        NecessityPatternRule(Regex("\\b(?:hpcl|bpcl|iocl|indian\\s*oil|shell\\s*petrol|metro|dmrc|bmtc|best\\s*bus|irctc|school\\s*fee|college\\s*fee|tuition|exam\\s*fee|home\\s*loan|auto\\s*loan|loan\\s*emi|lic\\s*premium|insurance\\s*premium|health\\s*insurance)\\b", RegexOption.IGNORE_CASE), NecessityTier.ESSENTIAL, "Commute, education, insurance, or scheduled EMI obligation"),
        NecessityPatternRule(Regex("\\b(?:tanishq|kalyan\\s*jewellers|malabar\\s*gold|caratlane|rolex|omega|tissot|taj\\s*hotels?|taj\\s*fort|oberoi|itc\\s*hotels?|leela\\s*palace|jw\\s*marriott|four\\s*seasons|fine\\s*dining|luxury\\s*resort|business\\s*class|first\\s*class|louis\\s*vuitton|gucci|sephora|apple\\s*store)\\b", RegexOption.IGNORE_CASE), NecessityTier.LUXURY, "Premium hospitality, fine luxury, or jewellery brand"),
        NecessityPatternRule(Regex("\\b(?:zomato|swiggy|dominos|mcdonalds?|kfc|pizza\\s*hut|starbucks|third\\s*wave|blue\\s*tokai|chaayos|chai\\s*point|bikanervala|haldirams?|barbeque\\s*nation|burger\\s*king|subway|cafe|dining|restaurant|takeaway)\\b", RegexOption.IGNORE_CASE), NecessityTier.OPTIONAL, "Dining out, café, or prepared food delivery"),
        NecessityPatternRule(Regex("\\b(?:netflix|spotify|jio\\s*hotstar|jiohotstar|disney|prime\\s*video|pvr|inox|bookmyshow|cinema|movie|concert|youtube\\s*premium|myntra|ajio|nykaa|flipkart|amazon\\s*shopping|decathlon|westside|zara|pantaloons|makemytrip|goibibo|yatra|indigo|airbnb|cleartrip|redbus)\\b", RegexOption.IGNORE_CASE), NecessityTier.OPTIONAL, "Entertainment subscription, discretionary retail, or leisure travel")
    )

    private class PortableHead(
        val classes: List<String>,
        val vocabIndex: Map<String, Int>,
        val idf: DoubleArray,
        val weights: Array<DoubleArray>,
        val bias: DoubleArray,
        val temperature: Double,
        val autoAssign: Double,
        val suggestReview: Double,
        val minMargin: Double,
        val minVocabHits: Int,
        val minWordHits: Int
    )

    private class LoadedModelBundle(
        val categoryHead: PortableHead,
        val necessityHead: PortableHead?
    )

    @Volatile
    private var cachedModel: LoadedModelBundle? = null
    private val ruleJson = Json { ignoreUnknownKeys = true }

    private fun parseHead(
        obj: kotlinx.serialization.json.JsonObject,
        defaultAutoAssign: Double,
        defaultSuggestReview: Double,
        defaultMinMargin: Double,
        defaultMinVocabHits: Int,
        defaultMinWordHits: Int
    ): PortableHead {
        val clsArr = obj.getValue("classes").jsonArray
        val classes = clsArr.map { it.jsonPrimitive.content }
        val vocabArr = obj.getValue("vocab").jsonArray
        val vocabIndex = HashMap<String, Int>(vocabArr.size * 2)
        for (i in vocabArr.indices) vocabIndex[vocabArr[i].jsonPrimitive.content] = i
        val idfArr = obj.getValue("idf").jsonArray
        val idf = DoubleArray(idfArr.size) { idfArr[it].jsonPrimitive.double }
        val wArr = obj.getValue("weights").jsonArray
        val weights = Array(wArr.size) { i ->
            val row = wArr[i].jsonArray
            DoubleArray(row.size) { j -> row[j].jsonPrimitive.double }
        }
        val bArr = obj.getValue("bias").jsonArray
        val bias = DoubleArray(bArr.size) { bArr[it].jsonPrimitive.double }
        val th = obj["thresholds"]?.jsonObject
        val singleTh = obj["threshold"]?.jsonPrimitive?.doubleOrNull
        return PortableHead(
            classes = classes,
            vocabIndex = vocabIndex,
            idf = idf,
            weights = weights,
            bias = bias,
            temperature = obj["temperature"]?.jsonPrimitive?.doubleOrNull ?: 1.0,
            autoAssign = th?.get("auto_assign")?.jsonPrimitive?.doubleOrNull ?: singleTh ?: defaultAutoAssign,
            suggestReview = th?.get("suggest_review")?.jsonPrimitive?.doubleOrNull ?: singleTh ?: defaultSuggestReview,
            minMargin = th?.get("min_margin")?.jsonPrimitive?.doubleOrNull ?: obj["min_margin"]?.jsonPrimitive?.doubleOrNull ?: defaultMinMargin,
            minVocabHits = th?.get("min_vocab_hits")?.jsonPrimitive?.intOrNull ?: defaultMinVocabHits,
            minWordHits = th?.get("min_vocab_hits")?.jsonPrimitive?.intOrNull ?: defaultMinWordHits
        )
    }

    private fun parseModel(raw: String): LoadedModelBundle {
        val json = Json.parseToJsonElement(raw).jsonObject
        val categoryHead = parseHead(json, 0.78, 0.58, 0.10, 2, 2)
        val necessityHead = json["necessity_model"]?.jsonObject?.let { nm ->
            parseHead(nm, 0.56, 0.56, 0.10, 2, 1)
        }
        return LoadedModelBundle(categoryHead = categoryHead, necessityHead = necessityHead)
    }

    internal fun clearCachedModelForTest() {
        cachedModel = null
    }

    internal fun loadModelFromJsonForTest(raw: String): Boolean {
        return runCatching {
            cachedModel = parseModel(raw)
            true
        }.getOrDefault(false)
    }

    private fun getOrLoadModel(context: Context?): LoadedModelBundle? {
        cachedModel?.let { return it }
        if (context == null) return null
        return runCatching {
            val raw = context.assets.open("spend_model_v2.json").bufferedReader().use { it.readText() }
            val model = parseModel(raw)
            cachedModel = model
            model
        }.getOrNull()
    }

    private fun resolveCategoryForUser(
        labelOrCanonical: String,
        categories: List<Category>,
        type: TransactionType
    ): Category? {
        val pool = categories.filter { it.type == type }
        if (pool.isEmpty()) return null
        val lower = labelOrCanonical.trim().lowercase(Locale.ROOT)
        pool.find { it.name.trim().lowercase(Locale.ROOT) == lower }?.let { return it }
        val canonicalKey = canonicalAliasToKey[lower] ?: lower
        val synonyms = canonicalFallbackSynonyms[canonicalKey] ?: listOf(lower)
        for (syn in synonyms) {
            pool.find { it.name.trim().lowercase(Locale.ROOT) == syn }?.let { return it }
        }
        return null
    }

    private fun isLikelyAmbiguousP2p(normalized: String): Boolean {
        if (Regex("\\b(?:upi|imps|p2p)\\b").containsMatchIn(normalized) && Regex("@(ok(?:sbi|icici|hdfcbank|axis)|ybl|axl|ibl|paytm)\\b").containsMatchIn(normalized)) return true
        return Regex("\\b(?:bharat\\s*pe\\s*merchant\\s*qr|payu\\s*aggregator|merchant\\s*terminal|checkout\\s*transaction)\\b").containsMatchIn(normalized)
    }

    fun normalizeNarration(raw: String): String {
        return preprocessIndianNarration(raw).trim()
            .lowercase(Locale.ROOT)
            .replace(Regex("\\b(?:upi\\s*)?(?:ref|reference|utr|rrn|txn(?:\\s*id)?)\\s*[:#-]?\\s*[a-z0-9-]{6,30}\\b", RegexOption.IGNORE_CASE), " ")
            .replace(Regex("\\b(?:inr|rs\\.?|₹)\\s*[\\d,]+(?:\\.\\d{1,2})?", RegexOption.IGNORE_CASE), " amount ")
            .replace(Regex("\\b\\d{8,}\\b"), " reference ")
            .replace(Regex("[^\\p{L}\\p{N}@._-]+"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
    }

    fun merchantFingerprint(narration: String): String {
        val normalized = normalizeNarration(narration)
        return normalized.split(" ")
            .filter { token -> !token.all { it.isDigit() } && token.isNotBlank() }
            .take(5)
            .joinToString(" ")
    }

    private fun sha256(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun resolveUserScope(context: Context, userId: String?): String {
        return userId?.takeIf { it.isNotBlank() }
            ?: runCatching { SecureStorage(context).getUserId()?.takeIf { it.isNotBlank() } }.getOrNull()
            ?: "default"
    }

    fun saveCategoryCorrection(
        context: Context,
        merchantText: String,
        categoryId: String,
        userId: String? = null
    ) {
        val fp = merchantFingerprint(merchantText)
        if (fp.isBlank()) return
        val scope = resolveUserScope(context, userId)
        val prefs = context.getSharedPreferences("spendsense_category_feedback_v1_$scope", Context.MODE_PRIVATE)
        prefs.edit().putString(sha256(fp), categoryId).apply()
    }

    fun getCategoryCorrection(
        context: Context,
        merchantText: String,
        userId: String? = null
    ): String? {
        val fp = merchantFingerprint(merchantText)
        if (fp.isBlank()) return null
        val scope = resolveUserScope(context, userId)
        val prefs = context.getSharedPreferences("spendsense_category_feedback_v1_$scope", Context.MODE_PRIVATE)
        return prefs.getString(sha256(fp), null)
    }

    fun cacheMerchantRules(context: Context, userId: String, rules: List<MerchantRuleApiDto>) {
        if (userId.isBlank()) return
        val prefs = context.getSharedPreferences("spendsense_merchant_rules_v1_$userId", Context.MODE_PRIVATE)
        runCatching {
            prefs.edit().putString("rules_json", ruleJson.encodeToString(rules)).apply()
        }
    }

    fun getCachedMerchantRules(context: Context, userId: String? = null): List<MerchantRuleApiDto> {
        val scope = resolveUserScope(context, userId)
        if (scope == "default") return emptyList()
        val prefs = context.getSharedPreferences("spendsense_merchant_rules_v1_$scope", Context.MODE_PRIVATE)
        val raw = prefs.getString("rules_json", null) ?: return emptyList()
        return runCatching { ruleJson.decodeFromString<List<MerchantRuleApiDto>>(raw) }.getOrDefault(emptyList())
    }

    private fun matchSyncedMerchantRule(
        context: Context?,
        narration: String,
        type: TransactionType,
        userId: String?
    ): MerchantRuleApiDto? {
        if (context == null) return null
        val fp = merchantFingerprint(narration)
        if (fp.isBlank()) return null
        val fullKey = normalizeNarration(narration)
        val rules = getCachedMerchantRules(context, userId)
        val expectedType = if (type == TransactionType.INCOME) "income" else "expense"
        return rules.firstOrNull { rule ->
            if (!rule.isEnabled || rule.transactionType != expectedType) return@firstOrNull false
            val rk = merchantFingerprint(rule.merchantKey)
            rk.isNotBlank() && (fp == rk || (rk.length >= 3 && (fp.contains(rk) || fullKey.contains(rk))))
        }
    }

    fun suggestCategory(
        context: Context?,
        narration: String,
        categories: List<Category>,
        type: TransactionType,
        amountPaise: Long = 25000L,
        paymentMode: PaymentMode = PaymentMode.ONLINE,
        userId: String? = null
    ): CategorySuggestion? {
        val normalized = normalizeNarration(narration)
        if (normalized.isBlank()) return null

        // 1. Explicit user-confirmed historical correction (user-scoped)
        if (context != null) {
            val correctedCatId = getCategoryCorrection(context, narration, userId)
            if (!correctedCatId.isNullOrBlank()) {
                val found = categories.find { it.id == correctedCatId && it.type == type }
                if (found != null) {
                    return CategorySuggestion(
                        category = found,
                        confidence = 1.0f,
                        method = "user_correction",
                        evidence = "You previously assigned this merchant to ${found.name}",
                        needsConfirmation = false
                    )
                }
            }

            // 1b. Cross-device synced user merchant rules
            val syncedRule = matchSyncedMerchantRule(context, narration, type, userId)
            if (syncedRule != null) {
                val found = categories.find { it.id == syncedRule.categoryId && it.type == type }
                    ?: syncedRule.categoryName?.let { resolveCategoryForUser(it, categories, type) }
                if (found != null) {
                    return CategorySuggestion(
                        category = found,
                        confidence = 1.0f,
                        method = "user_rule",
                        evidence = "Saved personal merchant rule \"${syncedRule.merchantKey}\" → ${found.name}",
                        needsConfirmation = false
                    )
                }
            }
        }

        val ambiguousP2p = isLikelyAmbiguousP2p(normalized)

        // 2. Stage 3 Verified Indian Merchant Catalog (first ordered match wins, matching Web engine)
        val combinedRuleText = preprocessIndianNarration(narration).lowercase(Locale.ROOT)
        for (rule in merchantAliases) {
            if (rule.pattern.containsMatchIn(combinedRuleText) || rule.pattern.containsMatchIn(normalized)) {
                val matchedCategory = resolveCategoryForUser(rule.categoryName, categories, type)
                if (matchedCategory != null) {
                    return CategorySuggestion(
                        category = matchedCategory,
                        confidence = 0.95f,
                        method = "verified_merchant",
                        evidence = "${rule.ruleType}: ${matchedCategory.name}",
                        needsConfirmation = false
                    )
                }
            }
        }
        if (type == TransactionType.INCOME) {
            val incomeVerified = listOf(
                PatternRule(Regex("\\b(?:monthly\\s*salary|salary\\s*payroll|payroll\\s*(?:oct|nov|dec|jan|feb|mar)|salary\\s*credit)\\b", RegexOption.IGNORE_CASE), "Salary", "verified_income"),
                PatternRule(Regex("\\b(?:freelance\\s*(?:payout|payment|income)|consulting\\s*(?:fee|payout|invoice)|invoice\\s*payout)\\b", RegexOption.IGNORE_CASE), "Freelance", "verified_income"),
                PatternRule(Regex("\\b(?:interest\\s*credited|fd\\s*interest|savings\\s*interest|dividend|cashback\\s*credited)\\b", RegexOption.IGNORE_CASE), "Other Income", "verified_income"),
                PatternRule(Regex("\\b(?:credit\\s*refund|refund\\s*for|chargeback|reversal\\s*credit)\\b", RegexOption.IGNORE_CASE), "Refunds", "verified_income")
            )
            for (rule in incomeVerified) {
                if (rule.pattern.containsMatchIn(combinedRuleText) || rule.pattern.containsMatchIn(normalized)) {
                    resolveCategoryForUser(rule.categoryName, categories, type)?.let { matched ->
                        return CategorySuggestion(matched, 0.95f, "verified_merchant", "${rule.ruleType}: ${matched.name}", false)
                    }
                }
            }
        }

        // 3. Stage 4 Portable calibrated linear model (spend_model_v2.json)
        val model = getOrLoadModel(context)
        if (model != null && !ambiguousP2p) {
            scoreCategoryHead(model.categoryHead, normalized, categories, type, amountPaise, paymentMode)?.let { return it }
        }

        // 4. Conservative weak-supervision keyword fallback (when ML abstains and counterparty isn't P2P)
        val votes = mutableListOf<PatternRule>()
        val hasGroceryShopping = Regex("\\bgrocery\\s+shopping\\b", RegexOption.IGNORE_CASE).containsMatchIn(normalized)
        if (!hasGroceryShopping && Regex("\\bshopping\\b", RegexOption.IGNORE_CASE).containsMatchIn(normalized)) {
            votes.add(PatternRule(Regex("\\bshopping\\b"), "Shopping", "transaction context"))
        }
        for (rule in transactionContexts) {
            if (rule.pattern.containsMatchIn(normalized)) votes.add(rule)
        }

        if (votes.isNotEmpty() && !ambiguousP2p) {
            val counts = mutableMapOf<String, Int>()
            for (vote in votes) counts[vote.categoryName] = (counts[vote.categoryName] ?: 0) + 1
            val sorted = counts.entries.sortedByDescending { it.value }
            val top = sorted.first()
            val totalVotes = votes.size
            val sourceTypes = votes.map { it.ruleType }.distinct().size
            val confidence = if (sourceTypes < 2) 0.5f else top.value.toFloat() / totalVotes.toFloat()

            if (!(sourceTypes >= 2 && confidence < 0.65f) && !(sorted.size > 1 && sorted[1].value == top.value)) {
                val matchedCategory = resolveCategoryForUser(top.key, categories, type)
                if (matchedCategory != null) {
                    val evidenceDetails = votes.filter { it.categoryName == top.key }
                        .joinToString("; ") { "${it.ruleType}: ${it.categoryName}" }
                    return CategorySuggestion(
                        category = matchedCategory,
                        confidence = confidence,
                        method = "weak_supervision",
                        evidence = evidenceDetails,
                        needsConfirmation = true
                    )
                }
            }
        }

        return null
    }

    private data class HeadPrediction(
        val topIndex: Int,
        val topProb: Double,
        val margin: Double,
        val vocabHits: Int,
        val wordOrVpaHits: Int
    )

    private fun scoreLinearHead(
        head: PortableHead,
        normalized: String,
        amountPaise: Long,
        type: TransactionType,
        paymentMode: PaymentMode
    ): HeadPrediction? {
        val rawWords = normalized.split(Regex("[\\s/._-]+")).filter { it.isNotEmpty() && !it.all { ch -> ch.isDigit() } }
        val infoWords = rawWords.filter {
            it.length >= 3 && !boilerplateTokens.contains(it) && !it.matches(Regex("[a-z]{0,3}\\d+[a-z]*")) && !it.contains("xxxx")
        }
        val tokens = mutableListOf<String>()
        infoWords.forEach { tokens.add("w:$it") }
        for (i in 0 until infoWords.size - 1) tokens.add("b:${infoWords[i]}_${infoWords[i + 1]}")
        Regex("([a-z0-9._-]+@[a-z0-9._-]+)").find(normalized)?.groupValues?.getOrNull(1)?.let { vpa ->
            vpa.substringBefore("@").replace(Regex("\\d+"), "").split(Regex("[._-]+"))
                .filter { it.length >= 3 && !boilerplateTokens.contains(it) }
                .forEach { tokens.add("vpa:$it") }
        }
        infoWords.filter { it.length >= 4 }.forEach { w ->
            val padded = "<$w>"
            for (i in 0..padded.length - 3) tokens.add("c3:${padded.substring(i, i + 3)}")
        }

        val counts = HashMap<String, Int>()
        tokens.forEach { counts[it] = (counts[it] ?: 0) + 1 }

        val activeIdx = mutableListOf<Int>()
        val rawVals = mutableListOf<Double>()
        var sumSq = 0.0
        var vocabHits = 0
        var wordOrVpaHits = 0

        for ((tok, tf) in counts) {
            val idx = head.vocabIndex[tok] ?: continue
            vocabHits += 1
            if (tok.startsWith("w:") || tok.startsWith("vpa:")) wordOrVpaHits += 1
            val tfW = if (tok.startsWith("w:") || tok.startsWith("vpa:") || tok.startsWith("b:")) 1.35 else 0.75
            val v = tfW * (1.0 + ln(tf.toDouble())) * head.idf[idx]
            activeIdx.add(idx)
            rawVals.add(v)
            sumSq += v * v
        }
        if (vocabHits < head.minVocabHits || wordOrVpaHits < head.minWordHits) return null

        val norm = if (sumSq > 0) sqrt(sumSq) else 1.0
        val logits = head.bias.copyOf()
        for (i in activeIdx.indices) {
            val v = rawVals[i] / norm
            val row = head.weights[activeIdx[i]]
            for (c in logits.indices) logits[c] += v * row[c]
        }

        val amtInr = (amountPaise.coerceAtLeast(100L)).toDouble() / 100.0
        val logAmt = (log10(amtInr) / 5.0).coerceAtMost(1.0)
        val dimText = head.vocabIndex.size
        val structVals = doubleArrayOf(
            logAmt,
            if (type == TransactionType.INCOME) 1.0 else 0.0,
            if (normalized.contains("upi") || normalized.contains("@")) 1.0 else 0.0,
            if (paymentMode == PaymentMode.ONLINE && !normalized.contains("upi")) 1.0 else 0.0,
            if (paymentMode == PaymentMode.CASH) 1.0 else 0.0,
            0.0
        )
        for (s in 0 until 6) {
            if (structVals[s] == 0.0 || dimText + s >= head.weights.size) continue
            val row = head.weights[dimText + s]
            for (c in logits.indices) logits[c] += structVals[s] * row[c]
        }

        val invTemp = 1.0 / head.temperature.coerceAtLeast(0.1)
        var maxScaled = Double.NEGATIVE_INFINITY
        for (c in logits.indices) {
            logits[c] *= invTemp
            if (logits[c] > maxScaled) maxScaled = logits[c]
        }
        val probs = DoubleArray(logits.size)
        var expSum = 0.0
        for (c in logits.indices) {
            val e = exp(logits[c] - maxScaled)
            probs[c] = e
            expSum += e
        }
        for (c in probs.indices) probs[c] /= expSum.coerceAtLeast(1e-9)

        var best = 0
        var second = 0.0
        for (c in probs.indices) {
            if (probs[c] > probs[best]) {
                second = probs[best]
                best = c
            } else if (c != best && probs[c] > second) {
                second = probs[c]
            }
        }
        val topProb = probs[best]
        val margin = topProb - second
        if (topProb < head.suggestReview || margin < head.minMargin) return null

        return HeadPrediction(best, topProb, margin, vocabHits, wordOrVpaHits)
    }

    private fun scoreCategoryHead(
        model: PortableHead,
        normalized: String,
        categories: List<Category>,
        type: TransactionType,
        amountPaise: Long,
        paymentMode: PaymentMode
    ): CategorySuggestion? {
        val pred = scoreLinearHead(model, normalized, amountPaise, type, paymentMode) ?: return null
        val matchedCategory = resolveCategoryForUser(model.classes[pred.topIndex], categories, type) ?: return null
        return CategorySuggestion(
            category = matchedCategory,
            confidence = pred.topProb.toFloat(),
            method = "hybrid_ml",
            evidence = "Calibrated offline model (${(pred.topProb * 100).toInt()}%) → ${matchedCategory.name}",
            needsConfirmation = pred.topProb < model.autoAssign
        )
    }

    /**
     * Independent necessity predictor mirroring Web's `classifyNecessity`:
     * User rules -> Independent merchant/Hinglish rules -> Calibrated `necessity_model`
     * -> Category heuristic -> Honest abstention (`null`). Never forces everything to Essential.
     */
    fun suggestNecessity(
        context: Context?,
        narration: String,
        cleanMerchant: String? = null,
        categoryName: String? = null,
        type: TransactionType = TransactionType.EXPENSE,
        amountPaise: Long = 25000L,
        paymentMode: PaymentMode = PaymentMode.ONLINE,
        userId: String? = null
    ): NecessitySuggestion? {
        if (type == TransactionType.INCOME) return null
        val combinedRaw = listOfNotNull(cleanMerchant, narration).joinToString(" ").trim()
        val normalized = normalizeNarration(combinedRaw)
        if (normalized.isBlank() && categoryName.isNullOrBlank()) return null

        // 1. Explicit synced user merchant rule
        matchSyncedMerchantRule(context, combinedRaw, type, userId)?.necessity?.let { necStr ->
            NecessityTier.fromString(necStr)?.let { tier ->
                return NecessitySuggestion(tier, 1.0f, "user_rule", "Saved personal merchant rule")
            }
        }

        // 2. Independent verified merchant & Hinglish rules
        val preprocessed = preprocessIndianNarration(combinedRaw).lowercase(Locale.ROOT)
        for (rule in verifiedNecessityRules) {
            if (rule.pattern.containsMatchIn(preprocessed) || rule.pattern.containsMatchIn(normalized)) {
                return NecessitySuggestion(rule.necessity, 0.85f, "verified_merchant", rule.reason)
            }
        }

        // 3. Independent calibrated necessity ML head (zero category leakage)
        val bundle = getOrLoadModel(context)
        val necHead = bundle?.necessityHead
        if (necHead != null && normalized.isNotBlank() && !isLikelyAmbiguousP2p(normalized)) {
            val pred = scoreLinearHead(necHead, normalized, amountPaise, TransactionType.EXPENSE, paymentMode)
            if (pred != null) {
                NecessityTier.fromString(necHead.classes[pred.topIndex])?.let { tier ->
                    return NecessitySuggestion(
                        necessity = tier,
                        confidence = pred.topProb.toFloat(),
                        method = "ml_model",
                        evidence = "Calibrated necessity model (${(pred.topProb * 100).toInt()}%)"
                    )
                }
            }
        }

        // 4. Category heuristic fallback only when category is known
        val catLower = categoryName?.lowercase(Locale.ROOT).orEmpty()
        if (catLower.isNotBlank()) {
            when {
                listOf("grocer", "utilit", "health", "rent", "emi", "loan", "insurance", "transport", "commute", "education", "bill")
                    .any { catLower.contains(it) } ->
                    return NecessitySuggestion(NecessityTier.ESSENTIAL, 0.65f, "category_heuristic", "Essential category heuristic")
                listOf("dining", "food", "entertainment", "shopping", "personal", "fitness", "hobby", "travel")
                    .any { catLower.contains(it) } ->
                    return NecessitySuggestion(NecessityTier.OPTIONAL, 0.65f, "category_heuristic", "Optional category heuristic")
                listOf("luxury", "indulgence", "jewel").any { catLower.contains(it) } ->
                    return NecessitySuggestion(NecessityTier.LUXURY, 0.65f, "category_heuristic", "Luxury category heuristic")
            }
        }

        // 5. Honest abstention -> stays Not classified (`null`)
        return null
    }
}
