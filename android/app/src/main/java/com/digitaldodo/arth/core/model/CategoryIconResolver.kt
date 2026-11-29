package com.digitaldodo.arth.core.model

import java.util.Locale

/**
 * Sanitizes stored category icon identifiers (including legacy database slugs like
 * "help-circle" or "shopping-bag") so Android screens never render raw ASCII slugs as text.
 */
object CategoryIconResolver {
    private val slugToEmoji = mapOf(
        "help-circle" to "",
        "circle-help" to "",
        "utensils" to "🍽️",
        "restaurant" to "🍽️",
        "car" to "🚗",
        "home" to "🏠",
        "zap" to "⚡",
        "heart-pulse" to "🏥",
        "film" to "🎬",
        "shopping-bag" to "🛍️",
        "graduation-cap" to "🎓",
        "sparkles" to "✨",
        "plane" to "✈️",
        "more-horizontal" to "📦",
        "briefcase" to "💼",
        "laptop" to "💻",
        "trending-up" to "📈",
        "coins" to "🪙",
        "shopping-cart" to "🛒",
        "gift" to "🎁",
        "rotate-ccw" to "↩️",
        "landmark" to "🏦",
        "arrow-left-right" to "🔄"
    )

    private val semanticNameToEmoji = listOf(
        Regex("grocer|supermarket|dairy|kirana", RegexOption.IGNORE_CASE) to "🛒",
        Regex("food|dining|restaurant|cafe", RegexOption.IGNORE_CASE) to "🍽️",
        Regex("transport|commute|fuel|cab|metro", RegexOption.IGNORE_CASE) to "🚗",
        Regex("housing|rent|home|maintenance", RegexOption.IGNORE_CASE) to "🏠",
        Regex("utilit|electric|gas|water|internet|telecom", RegexOption.IGNORE_CASE) to "⚡",
        Regex("health|medical|pharmacy|hospital", RegexOption.IGNORE_CASE) to "🏥",
        Regex("entertain|movie|stream|music", RegexOption.IGNORE_CASE) to "🎬",
        Regex("shop|retail|apparel", RegexOption.IGNORE_CASE) to "🛍️",
        Regex("educat|tuition|school|course", RegexOption.IGNORE_CASE) to "🎓",
        Regex("personal|salon|grooming|fitness", RegexOption.IGNORE_CASE) to "✨",
        Regex("travel|flight|hotel|holiday", RegexOption.IGNORE_CASE) to "✈️",
        Regex("emi|loan|debt", RegexOption.IGNORE_CASE) to "🏦",
        Regex("salary|payroll|wage", RegexOption.IGNORE_CASE) to "💼",
        Regex("freelance|consult", RegexOption.IGNORE_CASE) to "💻",
        Regex("invest|sip|mutual|dividend", RegexOption.IGNORE_CASE) to "📈",
        Regex("refund|cashback|reimburs", RegexOption.IGNORE_CASE) to "↩️",
        Regex("gift", RegexOption.IGNORE_CASE) to "🎁",
        Regex("uncategorized", RegexOption.IGNORE_CASE) to "❔",
        Regex("other", RegexOption.IGNORE_CASE) to "📦"
    )

    fun resolveDisplayGlyph(storedIcon: String?, categoryName: String? = null): String {
        val raw = storedIcon?.trim().orEmpty()
        if (raw.isNotEmpty()) {
            val lower = raw.lowercase(Locale.ROOT)
            val mapped = slugToEmoji[lower]
            if (mapped != null) {
                if (mapped.isNotEmpty()) return mapped
            } else if (!lower.matches(Regex("^[a-z0-9]+(?:-[a-z0-9]+)+$"))) {
                // Non-slug glyph (e.g. actual emoji chosen by user)
                return raw
            }
        }
        val name = categoryName?.trim().orEmpty()
        if (name.isNotEmpty()) {
            for ((regex, emoji) in semanticNameToEmoji) {
                if (regex.containsMatchIn(name)) return emoji
            }
        }
        return ""
    }
}
