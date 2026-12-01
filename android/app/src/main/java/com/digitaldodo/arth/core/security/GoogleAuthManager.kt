package com.digitaldodo.arth.core.security

import android.app.Activity
import android.content.Context
import android.util.Base64
import android.util.Log
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import com.digitaldodo.arth.BuildConfig
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import java.security.MessageDigest
import java.security.SecureRandom

sealed class GoogleAuthResult {
    data class Success(val idToken: String, val email: String?, val rawNonce: String) : GoogleAuthResult()
    object Cancelled : GoogleAuthResult()
    object NoCredential : GoogleAuthResult()
    data class Failure(val message: String, val cause: Throwable? = null) : GoogleAuthResult()
}

class GoogleAuthManager(context: Context) {
    private val credentialManager = CredentialManager.create(context)

    private fun generateNoncePair(): Pair<String, String> {
        val bytes = ByteArray(32)
        SecureRandom().nextBytes(bytes)
        val rawNonce = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        val digest = MessageDigest.getInstance("SHA-256").digest(rawNonce.toByteArray(Charsets.UTF_8))
        val hashedNonce = digest.joinToString("") { "%02x".format(it) }
        return rawNonce to hashedNonce
    }

    suspend fun signIn(activity: Activity): GoogleAuthResult {
        val serverClientId = BuildConfig.GOOGLE_WEB_CLIENT_ID.trim()
        if (serverClientId.isBlank()) {
            return GoogleAuthResult.Failure(
                "Google Sign-In client ID is not configured in this build. Sign in with your email or username and password."
            )
        }

        // First offer accounts that have already authorized SpendSense. This gives
        // returning users the Credential Manager bottom sheet and avoids a browser.
        val authorizedResult = requestGoogleId(activity, serverClientId, authorizedOnly = true)
        if (authorizedResult !is GoogleAuthResult.NoCredential) return authorizedResult

        // A first-time user may have a Google account on the device without having
        // authorized this app. Retry with all device accounts before reporting none.
        val anyAccountResult = requestGoogleId(activity, serverClientId, authorizedOnly = false)
        if (anyAccountResult !is GoogleAuthResult.NoCredential) return anyAccountResult

        return GoogleAuthResult.Failure(
            "Android Credential Manager found no Google account available for SpendSense on this device. Add a Google account or update Google Play services, then try again. You can also sign in with your email or username and password."
        )
    }

    private suspend fun requestGoogleId(
        activity: Activity,
        serverClientId: String,
        authorizedOnly: Boolean
    ): GoogleAuthResult {
        val (rawNonce, hashedNonce) = generateNoncePair()
        val option = GetGoogleIdOption.Builder()
            .setFilterByAuthorizedAccounts(authorizedOnly)
            .setServerClientId(serverClientId)
            .setAutoSelectEnabled(false)
            .setNonce(hashedNonce)
            .build()
        return requestCredential(
            activity,
            GetCredentialRequest.Builder().addCredentialOption(option).build(),
            rawNonce,
            attempt = if (authorizedOnly) "authorized_accounts" else "all_accounts"
        )
    }

    private suspend fun requestCredential(
        activity: Activity,
        request: GetCredentialRequest,
        rawNonce: String,
        attempt: String
    ): GoogleAuthResult {
        return try {
            val response = credentialManager.getCredential(
                request = request,
                context = activity
            )
            val credential = response.credential
            if (credential is CustomCredential &&
                credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
            ) {
                val googleIdTokenCredential = GoogleIdTokenCredential.createFrom(credential.data)
                GoogleAuthResult.Success(
                    idToken = googleIdTokenCredential.idToken,
                    email = googleIdTokenCredential.id,
                    rawNonce = rawNonce
                )
            } else {
                GoogleAuthResult.Failure("Unexpected credential type returned by Android Credential Manager.")
            }
        } catch (e: GetCredentialCancellationException) {
            logCredentialFailure(attempt, e)
            GoogleAuthResult.Cancelled
        } catch (e: NoCredentialException) {
            logCredentialFailure(attempt, e)
            GoogleAuthResult.NoCredential
        } catch (e: GetCredentialProviderConfigurationException) {
            logCredentialFailure(attempt, e)
            GoogleAuthResult.Failure(
                "Google Credential Provider is unavailable on this device. Ensure Google Play Services is updated, or sign in with email or username below.",
                e
            )
        } catch (e: GetCredentialUnsupportedException) {
            logCredentialFailure(attempt, e)
            GoogleAuthResult.Failure(
                "Native Google account selection is unsupported on this Android setup. Sign in with your email or username below.",
                e
            )
        } catch (e: GetCredentialException) {
            logCredentialFailure(attempt, e)
            val lower = (e.message ?: "").lowercase()
            val diagnosed = when {
                lower.contains("developer_error") || lower.contains("10:") || lower.contains("16:") ->
                    "Google Sign-In app signature or OAuth client mismatch detected. Verify the Android SHA-256 fingerprint in Google Cloud Console."
                lower.contains("network") ->
                    "Network error contacting Google Play Services. Check your internet connection and try again."
                else ->
                    e.message ?: "Google Sign-In failed (${e.type})."
            }
            GoogleAuthResult.Failure(diagnosed, e)
        } catch (e: Exception) {
            Log.w("GoogleAuthManager", "Credential Manager attempt=$attempt failed with ${e.javaClass.simpleName}")
            GoogleAuthResult.Failure(e.message ?: "Failed to authenticate with Google.", e)
        }
    }

    private fun logCredentialFailure(attempt: String, exception: GetCredentialException) {
        // Keep diagnostics useful without ever logging Google ID or session tokens.
        Log.w(
            "GoogleAuthManager",
            "Credential Manager attempt=$attempt failed with ${exception.javaClass.simpleName} (type=${exception.type})"
        )
    }
}
