package com.digitaldodo.arth.core.designsystem

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.password
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

const val PASSWORD_CHAR_REVEAL_DELAY_MS: Long = 700L

/**
 * Pure, ephemeral helper that determines which character index (if any) should remain briefly
 * unmasked after a text or cursor update. Never stores or logs plaintext passwords.
 */
internal object DelayedPasswordMasking {
    private const val MASK_CHAR = '\u2022'

    data class UpdateResult(
        val revealedIndex: Int?,
        val incrementGeneration: Boolean
    )

    fun resolveUpdate(
        previousText: String,
        previousSelection: TextRange,
        newText: String,
        newSelection: TextRange,
        isPasswordVisible: Boolean
    ): UpdateResult {
        if (isPasswordVisible || newText.isEmpty()) {
            return UpdateResult(revealedIndex = null, incrementGeneration = false)
        }

        // Pure cursor movement / selection change without text edit masks immediately.
        if (newText == previousText) {
            return if (newSelection != previousSelection) {
                UpdateResult(revealedIndex = null, incrementGeneration = false)
            } else {
                UpdateResult(revealedIndex = null, incrementGeneration = false)
            }
        }

        // Only reveal when exactly one character was inserted (not deleted, replaced, or pasted).
        if (newText.length == previousText.length + 1) {
            val insertedAt = findSingleInsertionIndex(previousText, newText)
            if (insertedAt != null && newSelection.collapsed && newSelection.start == insertedAt + 1) {
                return UpdateResult(revealedIndex = insertedAt, incrementGeneration = true)
            }
        }

        return UpdateResult(revealedIndex = null, incrementGeneration = false)
    }

    fun findSingleInsertionIndex(previousText: String, newText: String): Int? {
        if (newText.length != previousText.length + 1) return null
        var prefix = 0
        while (prefix < previousText.length && previousText[prefix] == newText[prefix]) {
            prefix++
        }
        val prevSuffix = previousText.substring(prefix)
        val newSuffix = newText.substring(prefix + 1)
        return if (prevSuffix == newSuffix) prefix else null
    }

    fun maskText(text: String, revealedIndex: Int?): String {
        if (text.isEmpty()) return ""
        return CharArray(text.length) { index ->
            if (revealedIndex != null && index == revealedIndex) text[index] else MASK_CHAR
        }.concatToString()
    }
}

private class DelayedPasswordVisualTransformation(
    private val revealedIndex: Int?
) : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val masked = DelayedPasswordMasking.maskText(text.text, revealedIndex)
        return TransformedText(AnnotatedString(masked), OffsetMapping.Identity)
    }

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is DelayedPasswordVisualTransformation) return false
        return revealedIndex == other.revealedIndex
    }

    override fun hashCode(): Int = revealedIndex ?: -1
}

@Composable
fun DelayedPasswordTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    isPasswordVisible: Boolean,
    onTogglePasswordVisibility: () -> Unit,
    colors: TextFieldColors,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    imeAction: ImeAction = ImeAction.Done,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    supportingText: @Composable (() -> Unit)? = null,
    toggleContentDescription: String = if (isPasswordVisible) "Hide password" else "Show password"
) {
    var textFieldValue by remember {
        mutableStateOf(TextFieldValue(text = value, selection = TextRange(value.length)))
    }
    var revealedIndex by remember { mutableStateOf<Int?>(null) }
    var revealGeneration by remember { mutableIntStateOf(0) }

    // Synchronize external clears/changes (e.g. form reset after submit or tab switch).
    LaunchedEffect(value) {
        if (value != textFieldValue.text) {
            textFieldValue = TextFieldValue(text = value, selection = TextRange(value.length))
            revealedIndex = null
        }
    }

    // Mask immediately when toggling visibility off or leaving composition.
    LaunchedEffect(isPasswordVisible) {
        revealedIndex = null
    }

    DisposableEffect(Unit) {
        onDispose {
            revealedIndex = null
        }
    }

    // Auto-mask the most recently typed character after the reveal window.
    LaunchedEffect(revealGeneration, revealedIndex) {
        val currentRevealed = revealedIndex ?: return@LaunchedEffect
        if (currentRevealed >= 0) {
            delay(PASSWORD_CHAR_REVEAL_DELAY_MS)
            revealedIndex = null
        }
    }

    val visualTransformation = if (isPasswordVisible) {
        VisualTransformation.None
    } else {
        DelayedPasswordVisualTransformation(revealedIndex)
    }

    OutlinedTextField(
        value = textFieldValue,
        onValueChange = { incoming ->
            val oldText = textFieldValue.text
            val oldSelection = textFieldValue.selection
            val update = DelayedPasswordMasking.resolveUpdate(
                previousText = oldText,
                previousSelection = oldSelection,
                newText = incoming.text,
                newSelection = incoming.selection,
                isPasswordVisible = isPasswordVisible
            )
            textFieldValue = incoming
            if (incoming.text != oldText) {
                revealedIndex = update.revealedIndex
                if (update.incrementGeneration) {
                    revealGeneration += 1
                }
                onValueChange(incoming.text)
            } else if (incoming.selection != oldSelection) {
                revealedIndex = null
            }
        },
        label = { Text(label) },
        supportingText = supportingText,
        modifier = modifier.semantics {
            if (!isPasswordVisible) {
                password()
            }
        },
        singleLine = true,
        enabled = enabled,
        shape = RoundedCornerShape(6.dp),
        colors = colors,
        visualTransformation = visualTransformation,
        trailingIcon = {
            IconButton(
                onClick = onTogglePasswordVisibility,
                enabled = enabled
            ) {
                Icon(
                    imageVector = if (isPasswordVisible) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                    contentDescription = toggleContentDescription,
                    tint = ArthTheme.colors.textMuted
                )
            }
        },
        keyboardOptions = KeyboardOptions(
            keyboardType = KeyboardType.Password,
            autoCorrectEnabled = false,
            imeAction = imeAction
        ),
        keyboardActions = keyboardActions
    )
}
