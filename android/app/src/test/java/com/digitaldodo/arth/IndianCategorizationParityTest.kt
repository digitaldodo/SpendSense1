package com.digitaldodo.arth

import com.digitaldodo.arth.core.model.Category
import com.digitaldodo.arth.core.model.NecessityTier
import com.digitaldodo.arth.core.model.PaymentMode
import com.digitaldodo.arth.core.model.TransactionType
import com.digitaldodo.arth.core.sms.IndianCategorizationEngine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File

class IndianCategorizationParityTest {

    private val seededCategories = listOf(
        Category(id = "c-food", name = "Food & Dining", type = TransactionType.EXPENSE, isDefault = true, sortOrder = 1),
        Category(id = "c-trans", name = "Transport", type = TransactionType.EXPENSE, isDefault = true, sortOrder = 2),
        Category(id = "c-house", name = "Housing", type = TransactionType.EXPENSE, isDefault = true, sortOrder = 3),
        Category(id = "c-util", name = "Utilities", type = TransactionType.EXPENSE, isDefault = true, sortOrder = 4),
        Category(id = "c-health", name = "Healthcare", type = TransactionType.EXPENSE, isDefault = true, sortOrder = 5),
        Category(id = "c-ent", name = "Entertainment", type = TransactionType.EXPENSE, isDefault = true, sortOrder = 6),
        Category(id = "c-shop", name = "Shopping", type = TransactionType.EXPENSE, isDefault = true, sortOrder = 7),
        Category(id = "c-edu", name = "Education", type = TransactionType.EXPENSE, isDefault = true, sortOrder = 8),
        Category(id = "c-pc", name = "Personal Care", type = TransactionType.EXPENSE, isDefault = true, sortOrder = 9),
        Category(id = "c-travel", name = "Travel", type = TransactionType.EXPENSE, isDefault = true, sortOrder = 10),
        Category(id = "c-other-exp", name = "Other Expense", type = TransactionType.EXPENSE, isDefault = true, sortOrder = 11),
        Category(id = "c-sal", name = "Salary", type = TransactionType.INCOME, isDefault = true, sortOrder = 1),
        Category(id = "c-free", name = "Freelance", type = TransactionType.INCOME, isDefault = true, sortOrder = 2),
        Category(id = "c-inv", name = "Investments", type = TransactionType.INCOME, isDefault = true, sortOrder = 3),
        Category(id = "c-other-inc", name = "Other Income", type = TransactionType.INCOME, isDefault = true, sortOrder = 4)
    )

    private fun resolveExistingFile(candidates: List<String>): File {
        for (c in candidates) {
            val f = File(c)
            if (f.exists()) return f
        }
        throw IllegalStateException("Could not find file in candidates: $candidates (cwd=${File(".").absolutePath})")
    }

    @Before
    fun setUp() {
        IndianCategorizationEngine.clearCachedModelForTest()
    }

    @Test
    fun androidAssetsModelFits180KbAndMatchesWebParityAndLatency() {
        val modelFile = resolveExistingFile(
            listOf(
                "src/main/assets/spend_model_v2.json",
                "app/src/main/assets/spend_model_v2.json"
            )
        )
        val modelBytes = modelFile.length()
        assertTrue("Android model size $modelBytes must stay < 180 KB", modelBytes < 180L * 1024L)

        val modelRaw = modelFile.readText(Charsets.UTF_8)
        val tLoad0 = System.nanoTime()
        assertTrue("Expected valid spend_model_v2.json payload", IndianCategorizationEngine.loadModelFromJsonForTest(modelRaw))
        val coldLoadMs = (System.nanoTime() - tLoad0) / 1_000_000.0

        val fixtureFile = resolveExistingFile(
            listOf(
                "../../ml/transaction-categorization/data/processed/web_android_parity_fixtures_v1.json",
                "../ml/transaction-categorization/data/processed/web_android_parity_fixtures_v1.json",
                "ml/transaction-categorization/data/processed/web_android_parity_fixtures_v1.json"
            )
        )
        val root = Json.parseToJsonElement(fixtureFile.readText(Charsets.UTF_8)).jsonObject
        val cases = root.getValue("cases").jsonArray

        // Warmup JVM JIT
        for (el in cases) {
            val obj = el.jsonObject
            val txType = if (obj.getValue("type").jsonPrimitive.content == "income") TransactionType.INCOME else TransactionType.EXPENSE
            val pm = if (obj.getValue("paymentMethod").jsonPrimitive.content == "cash") PaymentMode.CASH else PaymentMode.ONLINE
            IndianCategorizationEngine.suggestCategory(
                context = null,
                narration = obj.getValue("narration").jsonPrimitive.content,
                categories = seededCategories,
                type = txType,
                amountPaise = obj.getValue("amountInr").jsonPrimitive.long * 100L,
                paymentMode = pm
            )
        }

        val latenciesMs = mutableListOf<Double>()
        var normMatches = 0
        var categoryMatchesWeb = 0
        var categoryMatchesExpected = 0
        val mismatches = mutableListOf<String>()

        for (rep in 0 until 200) {
            for (el in cases) {
                val obj = el.jsonObject
                val id = obj.getValue("id").jsonPrimitive.content
                val narration = obj.getValue("narration").jsonPrimitive.content
                val txType = if (obj.getValue("type").jsonPrimitive.content == "income") TransactionType.INCOME else TransactionType.EXPENSE
                val pm = if (obj.getValue("paymentMethod").jsonPrimitive.content == "cash") PaymentMode.CASH else PaymentMode.ONLINE
                val amountPaise = obj.getValue("amountInr").jsonPrimitive.long * 100L

                val t0 = System.nanoTime()
                val androidNorm = IndianCategorizationEngine.normalizeNarration(narration)
                val suggestion = IndianCategorizationEngine.suggestCategory(
                    context = null,
                    narration = narration,
                    categories = seededCategories,
                    type = txType,
                    amountPaise = amountPaise,
                    paymentMode = pm
                )
                val dtMs = (System.nanoTime() - t0) / 1_000_000.0
                latenciesMs.add(dtMs)

                if (rep == 0) {
                    val webNorm = obj.getValue("webNormalized").jsonPrimitive.content
                    if (androidNorm == webNorm) normMatches++
                    else mismatches.add("$id norm mismatch: android='$androidNorm' web='$webNorm'")

                    val webCat = obj["webCategory"]?.let { if (it.jsonPrimitive.content == "null" && it.jsonPrimitive.isString.not()) null else it.jsonPrimitive.content }
                    val expectedCat = obj["expectedCategoryOrNull"]?.let { if (it.jsonPrimitive.content == "null" && it.jsonPrimitive.isString.not()) null else it.jsonPrimitive.content }
                    val androidCat = suggestion?.category?.name

                    if (androidCat == webCat) categoryMatchesWeb++
                    else mismatches.add("$id cat vs web mismatch: android='$androidCat' (${suggestion?.method}) web='$webCat'")

                    if (androidCat == expectedCat) categoryMatchesExpected++
                }
            }
        }

        latenciesMs.sort()
        val p50 = latenciesMs[(latenciesMs.size - 1) / 2]
        val p95 = latenciesMs[((latenciesMs.size - 1) * 0.95).toInt()]
        println(
            "ANDROID_PARITY_REPORT: cases=${cases.size} norm_matches=$normMatches/${cases.size} " +
                "cat_parity=$categoryMatchesWeb/${cases.size} expected_ok=$categoryMatchesExpected/${cases.size} " +
                "cold_load_ms=${"%.3f".format(coldLoadMs)} p50_ms=${"%.4f".format(p50)} p95_ms=${"%.4f".format(p95)} " +
                "model_bytes=$modelBytes mismatches=$mismatches"
        )

        assertEquals("Normalization parity failures: $mismatches", cases.size, normMatches)
        assertEquals("Category Web<->Android parity failures: $mismatches", cases.size, categoryMatchesWeb)
        assertEquals("Expected accuracy failures: $mismatches", cases.size, categoryMatchesExpected)

        // Write machine-readable report into ml/transaction-categorization/optimized-android-parity.json if writable
        val outDir = fixtureFile.canonicalFile.parentFile?.parentFile?.parentFile
        if (outDir != null) {
            File(outDir, "optimized-android-parity.json").writeText(
                """{"total_cases":${cases.size},"normalization_matches":$normMatches,"category_web_android_parity":$categoryMatchesWeb,"expected_accuracy":$categoryMatchesExpected,"model_bytes":$modelBytes,"cold_model_load_ms":${"%.4f".format(coldLoadMs)},"latency_ms":{"p50":${"%.4f".format(p50)},"p95":${"%.4f".format(p95)},"iterations":${latenciesMs.size}}}"""
            )
        }
    }

    @Test
    fun bajajFinanceEmiPrefersOtherExpenseOverHousingAndNoBrokerPrefersHousing() {
        val modelFile = resolveExistingFile(listOf("src/main/assets/spend_model_v2.json", "app/src/main/assets/spend_model_v2.json"))
        assertTrue(IndianCategorizationEngine.loadModelFromJsonForTest(modelFile.readText(Charsets.UTF_8)))

        val emi = IndianCategorizationEngine.suggestCategory(
            context = null,
            narration = "NACH DR Bajaj Finance Consumer Loan EMI",
            categories = seededCategories,
            type = TransactionType.EXPENSE
        )
        assertNotNull(emi)
        assertEquals("Other Expense", emi!!.category.name)

        val noBroker = IndianCategorizationEngine.suggestCategory(
            context = null,
            narration = "home loan EMI payment to NoBroker Rent Payment",
            categories = seededCategories,
            type = TransactionType.EXPENSE
        )
        assertNotNull(noBroker)
        assertEquals("Housing", noBroker!!.category.name)
    }

    @Test
    fun suggestNecessityDistinguishesTiersAndAbstainsOnAmbiguousP2p() {
        val modelFile = resolveExistingFile(listOf("src/main/assets/spend_model_v2.json", "app/src/main/assets/spend_model_v2.json"))
        assertTrue(IndianCategorizationEngine.loadModelFromJsonForTest(modelFile.readText(Charsets.UTF_8)))

        val essential = IndianCategorizationEngine.suggestNecessity(
            context = null,
            narration = "BESCOM Electricity Bill Payment",
            type = TransactionType.EXPENSE,
            amountPaise = 185000L
        )
        assertEquals(NecessityTier.ESSENTIAL, essential?.necessity)

        val optional = IndianCategorizationEngine.suggestNecessity(
            context = null,
            narration = "ZOMATO ONLINE ORDER BANGALORE",
            type = TransactionType.EXPENSE,
            amountPaise = 42900L
        )
        assertEquals(NecessityTier.OPTIONAL, optional?.necessity)

        val luxury = IndianCategorizationEngine.suggestNecessity(
            context = null,
            narration = "TANISHQ JEWELLERS MUMBAI",
            type = TransactionType.EXPENSE,
            amountPaise = 4500000L
        )
        assertEquals(NecessityTier.LUXURY, luxury?.necessity)

        val ambiguousP2p = IndianCategorizationEngine.suggestNecessity(
            context = null,
            narration = "UPI/P2P/rahulsharma@oksbi/Ref 4920192837",
            type = TransactionType.EXPENSE,
            amountPaise = 50000L
        )
        assertNull("Ambiguous P2P transfer must abstain rather than forcing Essential", ambiguousP2p)

        val income = IndianCategorizationEngine.suggestNecessity(
            context = null,
            narration = "Monthly Salary Credit",
            type = TransactionType.INCOME,
            amountPaise = 8500000L
        )
        assertNull(income)
    }
}
