package com.digitaldodo.arth

import androidx.compose.ui.text.TextRange
import androidx.credentials.exceptions.GetCredentialCustomException
import com.digitaldodo.arth.core.designsystem.DelayedPasswordMasking
import com.digitaldodo.arth.core.network.AuthErrorDiagnostics
import com.digitaldodo.arth.core.security.GoogleAuthManager
import com.digitaldodo.arth.core.security.GoogleAuthResult
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response

class DelayedPasswordAndGoogleAuthTest {

    @Test
    fun delayedPasswordRevealsOnlyMostRecentlyTypedCharacter() {
        val step1 = DelayedPasswordMasking.resolveUpdate(
            previousText = "",
            previousSelection = TextRange(0),
            newText = "a",
            newSelection = TextRange(1),
            isPasswordVisible = false
        )
        assertEquals(0, step1.revealedIndex)
        assertTrue(step1.incrementGeneration)
        assertEquals("a", DelayedPasswordMasking.maskText("a", step1.revealedIndex))

        val step2 = DelayedPasswordMasking.resolveUpdate(
            previousText = "a",
            previousSelection = TextRange(1),
            newText = "ab",
            newSelection = TextRange(2),
            isPasswordVisible = false
        )
        assertEquals(1, step2.revealedIndex)
        assertTrue(step2.incrementGeneration)
        assertEquals("\u2022b", DelayedPasswordMasking.maskText("ab", step2.revealedIndex))
    }

    @Test
    fun delayedPasswordMasksPreviousCharsAndHandlesMiddleInsertion() {
        val midInsert = DelayedPasswordMasking.resolveUpdate(
            previousText = "ac",
            previousSelection = TextRange(1),
            newText = "abc",
            newSelection = TextRange(2),
            isPasswordVisible = false
        )
        assertEquals(1, midInsert.revealedIndex)
        assertEquals("\u2022b\u2022", DelayedPasswordMasking.maskText("abc", midInsert.revealedIndex))
    }

    @Test
    fun delayedPasswordMasksImmediatelyOnPasteBackspaceAndCursorMove() {
        val pasted = DelayedPasswordMasking.resolveUpdate(
            previousText = "a",
            previousSelection = TextRange(1),
            newText = "aSecret99",
            newSelection = TextRange(9),
            isPasswordVisible = false
        )
        assertNull(pasted.revealedIndex)
        assertFalse(pasted.incrementGeneration)
        assertEquals("\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022", DelayedPasswordMasking.maskText("aSecret99", pasted.revealedIndex))

        val backspaced = DelayedPasswordMasking.resolveUpdate(
            previousText = "abc",
            previousSelection = TextRange(3),
            newText = "ab",
            newSelection = TextRange(2),
            isPasswordVisible = false
        )
        assertNull(backspaced.revealedIndex)
        assertFalse(backspaced.incrementGeneration)

        val cursorMoved = DelayedPasswordMasking.resolveUpdate(
            previousText = "abc",
            previousSelection = TextRange(3),
            newText = "abc",
            newSelection = TextRange(1),
            isPasswordVisible = false
        )
        assertNull(cursorMoved.revealedIndex)
        assertFalse(cursorMoved.incrementGeneration)
    }

    @Test
    fun googleTokenRejectionNeverReportsPasswordError() {
        val response = Response.error<String>(
            401,
            """{"code":"INVALID_GOOGLE_TOKEN","error":"Invalid token"}"""
                .toResponseBody("application/json".toMediaType())
        )
        val diagnosed = AuthErrorDiagnostics.diagnoseGoogleSignIn(HttpException(response))
        assertFalse(diagnosed.contains("password", ignoreCase = true))
        assertTrue(diagnosed.contains("Google", ignoreCase = true))
    }

    @Test
    fun credentialExceptionClassificationSeparatesConfigNetworkAndPlayServices() {
        val configEx = GetCredentialCustomException("TYPE", "16: Caller not verified or cannot find a matching credential")
        val netEx = GetCredentialCustomException("TYPE", "7: Network error contacting Play Services")
        val psEx = GetCredentialCustomException("TYPE", "17: API_NOT_CONNECTED Play Services unavailable")

        assertTrue(GoogleAuthManager.classifyGetCredentialException("com.digitaldodo.arth.debug", configEx) is GoogleAuthResult.ConfigurationError)
        assertTrue(GoogleAuthManager.classifyGetCredentialException("com.digitaldodo.arth.debug", netEx) is GoogleAuthResult.NetworkError)
        assertTrue(GoogleAuthManager.classifyGetCredentialException("com.digitaldodo.arth.debug", psEx) is GoogleAuthResult.PlayServicesUnavailable)
    }
}
