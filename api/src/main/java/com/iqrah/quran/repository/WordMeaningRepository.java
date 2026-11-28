package com.iqrah.quran.repository;

import com.iqrah.quran.entity.WordMeaning;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface WordMeaningRepository extends JpaRepository<WordMeaning, Long> {

    List<WordMeaning> findByAyahIdOrderByWordIndex(Integer ayahId);

    List<WordMeaning> findByAyahIdIn(List<Integer> ayahIds);
}
