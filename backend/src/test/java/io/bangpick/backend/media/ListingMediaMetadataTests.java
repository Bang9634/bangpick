package io.bangpick.backend.media;

import static io.bangpick.backend.media.MediaStorage.Access.READ;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

import java.net.URI;
import java.time.Instant;
import org.junit.jupiter.api.Test;

class ListingMediaMetadataTests {
    @Test
    void oldPlyOnlyResultHasNoMetadataAndOneReadGrant() {
        MediaStorage storage = mock(MediaStorage.class);
        MediaJob job = mock(MediaJob.class);
        Instant expires = Instant.now().plusSeconds(300);
        when(job.resultKey()).thenReturn("result/room.ply");
        when(job.resultBytes()).thenReturn(80L);
        when(storage.grant("result/room.ply", READ, expires))
                .thenReturn(new MediaStorage.Grant("ply", URI.create("https://example.test/ply")));
        var files = ListingMedia.readFiles(storage, job, expires);
        assertThat(files.metadata()).isNull();
        assertThat(files.collision()).isNull();
        assertThat(files.grantIds()).containsExactly("ply");
        verify(storage).grant("result/room.ply", READ, expires);
        verifyNoMoreInteractions(storage);
    }

    @Test
    void metadataGrantFailureRevokesBothEarlierGrantsEvenIfOneRevokeFails() {
        MediaStorage storage = mock(MediaStorage.class);
        MediaJob job = mock(MediaJob.class);
        Instant expires = Instant.now().plusSeconds(300);
        when(job.resultKey()).thenReturn("room.ply");
        when(job.collisionKey()).thenReturn("room.collision.glb");
        when(job.collisionBytes()).thenReturn(30L);
        when(job.metadataKey()).thenReturn("room.meta.json");
        when(storage.grant("room.ply", READ, expires))
                .thenReturn(new MediaStorage.Grant("ply", URI.create("https://example.test/ply")));
        when(storage.grant("room.collision.glb", READ, expires))
                .thenReturn(new MediaStorage.Grant("glb", URI.create("https://example.test/glb")));
        RuntimeException failure = new IllegalStateException("metadata grant failed");
        when(storage.grant("room.meta.json", READ, expires)).thenThrow(failure);
        doThrow(new IllegalStateException("revoke failed")).when(storage).revoke("ply");
        assertThatThrownBy(() -> ListingMedia.readFiles(storage, job, expires)).isSameAs(failure);
        verify(storage).revoke("ply");
        verify(storage).revoke("glb");
        assertThat(failure.getSuppressed()).hasSize(1);
    }
}
